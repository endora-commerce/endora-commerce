# Implementation Plan: Product visibility rules — admin roles by catalogue price, and a configurable website rule

**Branch**: `202-product-visibility-rules` | **Date**: 2026-11-25 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/202-product-visibility-rules/spec.md` (Clarifications 2026-11-24; owner answers
RQ-1 **A**, RQ-2 **C**, RQ-3 **A** of 2026-11-25). Issue #1908.
**Measured against**: `origin/master` **`c3e8a8755`** (the spec cited `67351db04`; the line
numbers these design documents cite were read at `c3e8a8755`; the spec's own F1 – F9 citations
were not all re-checked). Spec 192 re-measured on its fork branch
`feat/192-quote-request-draft-share` at `53db5236f` (not on `origin`, no PR): it touches no file under
`orders/` or `packages/admin-kit/`, but does touch `carts/.../cart-conversion-service.ts`,
`packages/contracts/src/{errors,index}.ts`, the error-code reference ledgers, `_i18n` bundles,
`carts/docs/carts.md`, `docs/docs/upgrading-an-instance.md` (en + pl; T094 merges there), the OpenAPI baseline and the migrations registry — conflict risk with T003,
T004, T008, T025, T092, T094 (tasks.md header). Open PR #1914 (quote_requests port): re-measure before 9a.

**Amended 2026-11-30 (owner decision "Queue index updates", after T098)**: `search` joins the
touched owners — per-product index updates go through a new `search.index_sync` queue (research
R-22; Phase 11, T104 – T117). Re-measured `packages/modules/search`, `packages/platform/src/events`
and `packages/platform/src/kernel/sales-channels` at `origin/master` `4d77386d82`: only a version bump
(`271f1b5c55`) since this branch's base.

**Phases 9a / 9b re-designed (2026-12-02)** on `feat/193-product-visibility-rules`
(containing `master` `ba325b30f8` with spec 192, PR #2009) and the owner answers of 2026-12-02 (Q1 – Q4,
spec.md *Session 2026-12-02*): § *Phases 9a / 9b — design*, research R-23 (line checks) and R-24
(sales-team allowance). Upstream drift at that date: § *Sequencing and spec 192*.

**Block 9a-3 added (2026-12-03)** on `feat/193-product-visibility-rules` (9a-1 built)
for the owner decisions D1 – D5, D7 – D10 and P1 – P4 (spec.md *Session 2026-12-03*; FR-095 – FR-103, SC-010,
User Story 5): § *Block 9a-3 — design*, research R-25, contracts/admin-api.md §4, ports.md §7,
threat-model.md TM-17 – TM-19.

**Merged `origin/master` (2026-12-04)**; architect ruling before block 9b (research
R-26):
- 9b's anchors are re-measured, and its placement half now sits inside the `order.place` Command
  (§ *Sales-team allowance*, tasks.md Phase 9b);
- the admin quick order on behalf is added as gated block 9c (tasks.md Phase 9c);
- `orderCommandPort.place` is recorded as TM-20;
- two scope questions and one minor one go to the owner (§ *Open for the product owner*, items 5 – 7),
  plus one product-owner confirmation (item 8). **All four answered 2026-12-04** (spec.md D18 – D21).

**Rebased (2026-11-25, after Phase 3)** onto `origin/master` **`26a40f13a`** (#1910, MikroORM 7.2.11 with legacy decorators): entity decorators come from `@mikro-orm/decorators/legacy`; no file this plan cites by line changed in that drift except entity imports (`price_lists` entities, catalog ordering). Phase 4 on is built on MikroORM 7; earlier line citations stay as measured at `c3e8a8755`.

## Summary

A new detachable module **`product_visibility_rules`** owns the configuration (visibility
categories, per-currency catalogue-price designations, role → category mappings, named product
rules, website-rule attachments) and two derived, module-owned tables: the **catalogue-price
flags** per product and per variant (does a catalogue price exist in currency C; is it above
zero), refreshed by a BullMQ worker from a **new batched `price_lists` read** that runs the
pricing engine's own resolver over a fixed profile `[base book, designated book]` (FR-006: no
second resolver), and the **website-rule** evaluation that writes storefront channel membership.

- **Admin reads** (catalog list, counts, select-all, batch-by-id, global search, every by-id
  route, `/variants`, the price book grid's product and variant lines) are narrowed **inside the paging statement** by a SQL predicate the module
  hands `catalog` through a port — the shape `inventoryStockReadPort.predicate` already uses
  (`catalog/backend/services/catalog-admin.service.ts:1868`). `catalog` declares the edge
  `degrades-without`: module off ⇒ no narrowing, exactly as never installed (FR-073).
- **By-id absence** is one guard seam in `catalog`'s admin route registration plus a
  route-inventory test that derives every `/api/v1/admin/catalog/products/:id…` route from the
  running app and asserts "hidden ≡ non-existent" per route (R-7).
- **Governed channel membership** is enforced where every membership write already goes: the
  kernel's `SalesChannelMembershipService`
  (`packages/platform/src/kernel/sales-channels/sales-channel-membership.service.ts`). A module
  contributes a **membership governor**; the service **skips** governed channels by default
  (automatic writers — create, duplicate, import, connectors — comply unchanged) and **refuses**
  where the caller says it is a manual write (the channel-side routes in `sales_channels`, the
  catalog bulk update). Only the governor's own token writes a governed channel (R-10).
- **Order/quote line refusals and the "no fixed price" marker** (FR-037, FR-039 – FR-043, RQ-2 C)
  and the **sales-team purchase paths for rule-excluded products** (FR-090, FR-091, OQ-B B + Q3)
  are separate phases (9a, 9b); the gate on spec 192 is released (192, PR #2009, merged 2026-11-30).
  Line checks run in `orders`' services and inside `quote_requests`' two operator Commands, after
  192's `pairLines` decides new vs existing lines; the refusal is raised by this module's port. The
  sales-team allowance is one optional flag on `catalog`'s availability scope, set by the callers of
  the sales-team paths (§ *Phases 9a / 9b — design*).

All owner questions are answered (§ *Owner answers*). The earlier question of releasing the order checks
before spec 192 merged is moot: 192 merged on 2026-11-30 and the gate is released.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.17 (repo baseline).
**Primary Dependencies**: existing only — Fastify, MikroORM (PostgreSQL), Zod, BullMQ, ioredis,
the platform Command Bus and command hooks (`@endora-commerce/platform/commands`), React 19 admin
with `@endora-commerce/admin-kit`. **No new runtime dependency.** Phase 11 adds `bullmq` and
`ioredis` as **peer** dependencies of `@endora-commerce/mod-search` (already in the lockfile at
`5.76.1` / `5.10.1` through the platform, `pwa` and this module; Complexity Tracking).
**Storage**: PostgreSQL. New module tables (data-model.md): 6 configuration tables, 4 derived
price-flag tables, 4 website-rule work tables. No column added to another module's table.
**Testing**: Vitest — co-located module tests (`packages/modules/product_visibility_rules/src/**/*.test.ts`),
backend contract/integration suites (`backend/test/{contract,integration}/product_visibility_rules/`,
`…/catalog/`, `…/price_lists/`, `…/sales_channels/`), one perf bench
(`backend/test/perf/product_visibility_rules/`), admin component tests (`admin/test/modules/product_visibility_rules/`).
**Target Platform**: backend API + worker, Admin SPA. Storefront code unchanged (it already
honours channel membership — spec F8). The `search.index_sync` consumer runs where `search`'s
other workers run (`searchRunWorkers`); API processes only mark.
**Project Type**: modular monorepo; one new module; touched owners: `price_lists` (one read port, one event, the price book grid's
narrowing), `catalog` (enforcement seam; R-21 / R-22 listing-tag drops), platform kernel (membership governor), 
`sales_channels` (manual-write intent), `admin_users` (role-screen zones), **`search`** (index-sync
queue, R-22), `packages/contracts` (the `search.index.products_synced` event); Phases 9a / 9b:
`orders`, `quote_requests`, `carts`, `catalog` (availability allowance, marker field),
`packages/admin-kit` (picker / browser marker).
**Performance Goals** (architect-set budgets, owner may override; measured by T035):
restricted admin list/count page p95 ≤ **unrestricted p95 + 50 ms** and ≤ **300 ms** at 50 000
products × 3 currencies; targeted price change → admin flags ≤ **60 s** (p95 ≤ 5 s);
catalogue-wide change or designation change → ≤ **150 s** per currency (the SC-005 bound of the
price surface); governed-channel membership ≤ **5 min** (FR-061) — after R-22 split into the
**commit** (rule confirm → memberships committed and dispatched: asserted < 300 s, target ≤ 60 s at
34 288 admissions; dispatch measured per subscriber, regression bound fixed by T117) and the **index
catch-up** (→ pending set empty, live Meilisearch, 4 channels: target ≤ 4 min); **asserted end to
end: rule confirm → index caught up ≤ 300 s** (T114); restricted admin global search
stays under the constitution's product-search target (< 200 ms p95, *Performance & Scale Targets*).
Scale: 50 000 products / 150 000 variants is inside the constitution's "hundreds of thousands of
products including variants"; the rebuild bound grows linearly and is re-measured by T098.
**Constraints**: hidden ≡ absent on every by-id route (FR-033); no response counts hidden
products (FR-031, FR-034); unrestricted answers byte-identical (SC-003); module off ⇒ as never
installed (FR-073); no window before admission (FR-059).
**Scale/Scope**: ~45 backend files, ~14 admin files, 2 contracts files, 1 platform file + port
type, 2 module migrations. Owner of the gated phase's files: spec 192 first.

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1 design — passes with three recorded deviations
(Complexity Tracking). Re-checked 2026-11-30 for Phase 11 (R-22): passes, two more deviations
recorded (the `search` peer dependencies; storefront search eventually consistent for every
per-product change). Re-checked 2026-12-02 for Phases 9a / 9b (R-23, R-24): passes, no new deviation —
see the 9a / 9b rows below the table.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | All new state in `product_visibility_rules` (R-22: the index-sync set and queue are `search`'s own; `catalog` learns of a catch-up from the `search.index.products_synced` event, never by import). Cross-module only through ports: `catalog` resolves `adminProductVisibilityPort`; the module resolves `catalogueReferencePricePort` (`price_lists`), `permissionService` (`admin_roles`), catalog read ports, `currencyReadPort`; SQL against module tables is produced only by the owner and embedded by the caller (precedent `inventoryStockReadPort`). No table of another module is read or written. |
| II API-first | Pass | Zod first: new `packages/contracts/src/product-visibility.ts`; the R-22 event schema in `packages/contracts/src/search.ts` before its emitter (T107); additive optional fields on the admin product list/variant schemas (gated phase). `contracts/` lists every shape. |
| III TDD (NN) | Pass | Each phase opens with failing tests; FR → test map in tasks.md. |
| IV YAGNI / deps | Pass | No dependency. No override table (constraint only, R-12). No per-user visibility. |
| V / VI / VIII | Pass | Module id `product_visibility_rules` (plural snake_case); tables plural; English artefacts. |
| VII SEO / performance | Pass, with R-22 | Storefront code unchanged; membership drives listings, PDP and index. After R-22 the Meilisearch-backed search and type-ahead follow a change after the index catch-up (target ≤ 4 min at 34 288 products, seconds for one product); evicted products are never served meanwhile (hydration through the live membership) — only facet counts may lag. Product search p95 unaffected (reads unchanged). |
| IX UI reuse | Pass | Admin-kit primitives; role screens through `AdminZone` (`packages/admin-kit/src/zones/AdminZone.tsx`). |
| X Queues | Pass | Flag refresh, rule preview, rule apply and reconcile are BullMQ workers registered through `ctx.worker`; producers only enqueue; handlers idempotent (generation + marks). Co-location with the API is allowed (low steady volume); the first attach is bulk and SHOULD run in the worker process (noted for deploy). **R-22**: `search`'s per-product index updates move off the event dispatch onto its own `search.index_sync` worker (`ctx.worker`, concurrency 1, one drainer by lease), state in a Redis pending set, BullMQ as the clock — the command-outbox drain's shape. Idempotent: a pass writes current state for ids only. |
| XI Tenancy (NN) | Pass | All new tables are **platform-global** instance configuration / derived catalogue facts (FR-075); classified in the entity classification ledger. Workers run under `enterSystemScope(reason)`. R-22 adds no table: the pending set holds product ids (platform-global catalogue), the drain opens the system scope only when there is work. |
| XII Channel scoping (NN) | Pass | Membership read and written only through `SalesChannelMembershipService`; the governor is a check inside that accessor, not a second writer. |
| XIII Command Bus (NN) | Pass | Every configuration write is a Command (`product_visibility.*`); rule-driven membership writes keep the kernel's existing per-row audit and add a `source` naming the rule (FR-072). |
| XIV Entity-agnostic | Pass | The kernel governor is entity-type agnostic (a governor declares which entity types it governs). |
| XV Untouched core | Pass | No deployment names; FR-075. |
| XVI Palette | Pass | Two palette actions (configuration, website rules). |
| XVII Toggleable (NN) | Pass, with R-3 | Deactivatable; **activation default off** (R-3, OQ-C). Off ⇒ no narrowing, no refusal, no skip, no evaluation; memberships stay as last computed. Off-state test per surface (T024, T050, T061, T069, T078, T088). R-22: `search` off ⇒ nothing marked (`ctx.subscribe`), the drain paused (`ctx.worker`), pending ids drain on re-enable; off-state case in T106. |

**Phases 9a / 9b re-check (2026-12-02)**:
- **I Modular**: the new edges are `orders` → `adminProductVisibilityPort` and
  `quote_requests` → `adminProductVisibilityPort`, both `degrades-without`. `catalog` already consumes
  `productRuleGovernancePort` (T070). `carts` and `orders` gain no edge for 9b: the allowance is
  `catalog`'s (R-24). No module reads another module's table.
- **II API-first**: the following are additive optional fields, each with a changeset:
  `assertLinesInCategory` and `noFixedPrice` on the port, `ProductAvailabilityScope.admitRuleExcluded`,
  `noFixedPrice` on the admin product row and on the admin quote line, the `addItems` /
  `createForCustomer` options and the `placeOrder` option.
- **III TDD**: every phase below opens with its failing tests.
- **XIII Command Bus**: no new write. The quote check runs inside the existing Commands' `run`, so a
  refusal rolls back with nothing audited. There is **no new command hook**, so no
  `commandHookOrder` entry is needed (R-23).
- **XVII**: with the module off, no refusal, no marker and no allowance (T088, T089, T090 off
  cases).

**Re-check after the master merge (2026-12-04, R-26)**:
- **II API-first**: correction. The `placeOrder` option `admitRuleExcluded` is internal to
  `orders` (not `OrderPlaceOptions`), so it is not a contract change.
- **I Modular**: block 9c, if the owner answers A, adds one `degrades-without` edge,
  `quick_order` → `adminProductVisibilityPort`.
- **XIII**: no new write and no command hook; the `order.place` hookable action is untouched.

Verdict: pass, no new deviation.
- **XII**: channel scoping is unchanged for buyers. The allowance is asked only on sales-team paths
  and lives in the owner of the availability rule.

**Block 9a-3 re-check (2026-12-03; R-25)** — passes, no new deviation, no new dependency:
- **I Modular**: two new `degrades-without` edges, `api_keys` → `adminProductVisibilityPort` and
  `admin_users` → `adminProductVisibilityPort`, both in `nonBindingDependencies` (precedent: the
  `assets_library` entry in `admin_users/manifest.ts:127`; `product_visibility_rules` reaches
  `admin_users` transitively, so a binding edge would close a cycle). `customers` gains **no** edge: it
  asks `admin_users`' `impersonationPort` (already a dependency) through the new
  `assertMayStart`. No module reads another module's table; the restriction is the shell's
  `narrowsAdminProducts(scopeFor(id))`, the same predicate as list narrowing.
- **II API-first**: contracts first — `isRestrictedAdmin` and `PRODUCT_VISIBILITY_RESTRICTED_REASON`
  (`CON/product-visibility.ts`), `ImpersonationPort.assertMayStart` (`CON/admin-users.ts`), the
  optional `productVisibilityRestricted?: true` on `adminMeResponseSchema` (`CON/admin.ts`), the two
  new values of `productVisibilityRoleWarningSchema`. `ApiKeyService.create`'s
  `createdByAdminUserId` becomes required (composer-facing; upgrade note).
- **III TDD**: each part opens with failing tests; the regression pins (US5-8, US5-9, US5-10) are
  marked as passing today.
- **XI Tenancy / XIII Command Bus**: no new write, no new table. The port refusal comes before any
  Command runs; the API-key and impersonation refusals come before the audit entry, the reason row,
  the key row and the session (nothing audited for a refusal, as for every other refusal of these
  routes).
- **XVII Toggleable**: with `product_visibility_rules` absent, disabled or switched off, no API-key
  or impersonation refusal, no `/me` field, no disabled action, no overview (FR-100, FR-102, FR-103).
  **The one exception is deliberate**: the port's customer refusal (FR-095) is `quote_requests`' own
  authorisation and holds whatever that module's state (P3).
- **IX UI reuse**: admin-kit `useAuth`, `aria-disabled` as in `SaveSessionActions.tsx`, and the kit's
  `RowActionMenuItem.disabledReason` for a menu entry; the reason is always-visible text (D16), no
  hover primitive.

## Project Structure

### Documentation (this feature)

```text
specs/202-product-visibility-rules/
├── spec.md            # endora-commerce-product-owner
├── plan.md            # this file
├── research.md        # R-1 … R-22 decisions with rejected alternatives (R-17: threat-model amendments;
│                      # R-22: search index queue)
├── threat-model.md    # independent security review (TM-1 … TM-16); mapped to tasks at the end of tasks.md
├── data-model.md      # tables, derived tables, states
├── quickstart.md      # how to see each user story working
├── contracts/
│   ├── admin-api.md           # configuration API + catalog/orders/quote shape changes
│   ├── ports.md               # adminProductVisibilityPort, productRuleGovernancePort,
│   │                          # catalogueReferencePricePort, kernel membership governor
│   └── events-and-errors.md   # price_lists.catalogue_prices_changed, error codes, audit actions
└── tasks.md
```

### Source Code (repository root)

```text
packages/modules/product_visibility_rules/          # NEW module (R-1)
├── package.json  i18n/{en,pl}.json  docs/{en,pl}/…
└── src/
    ├── manifest.ts                                  # permissions, actions, activation (default off),
    │                                                # dependencies, nonBindingDependencies, errorCodes
    ├── migrations/                                  # scaffolded by migration:new
    ├── backend/
    │   ├── index.ts                                 # registerModule: ports, routes, workers, subscribers,
    │   │                                            # command hooks, governor contribution
    │   ├── entities/                                # config + derived tables
    │   ├── commands/                                # product_visibility.* Commands
    │   ├── services/
    │   │   ├── visibility-config.service.ts         # categories, conditions, mappings, designations
    │   │   ├── admin-visibility-scope.ts            # resolveScope, predicates, line checks
    │   │   ├── catalogue-price-flags.ts             # generation, marks, refresh, swap
    │   │   ├── product-rule-evaluator.ts            # pure evaluator over facts
    │   │   ├── website-rule.service.ts              # attach / change / detach, preview, apply
    │   │   └── membership-governor.ts               # kernel governor implementation
    │   ├── workers/{catalogue-price-flags,website-rule}-worker.ts
    │   └── routes.admin.ts
    └── admin/                                       # screens, palette, role zones, list banner
packages/contracts/src/product-visibility.ts         # NEW
packages/modules/price_lists/src/backend/services/{book-pricing,pricing-service,catalogue-reference-price}.ts
packages/platform/src/kernel/sales-channels/{sales-channel-membership.service,membership-governors}.ts
packages/platform/src/kernel/ports/sales-channel.ts  # additive options
packages/modules/catalog/src/backend/{index.ts,routes.admin.ts,admin-search-provider.ts}
packages/modules/catalog/src/backend/services/{catalog-admin.service,catalog-admin-search.service,catalog-bulk-update.service}.ts
packages/modules/catalog/src/manifest.ts             # nonBindingDependencies entry
packages/modules/sales_channels/src/backend/routes.admin.ts   # onGoverned: 'refuse'
packages/modules/admin_users/src/admin/pages/AdminRolesPage.tsx  # zone hosts
# Phase 11 (R-22):
packages/modules/search/src/backend/services/{search-indexer,search-index-sync,search-event-subscriber}.ts
packages/modules/search/src/backend/workers/search-index-sync-worker.ts   # NEW
packages/modules/search/src/backend/index.ts   packages/modules/search/package.json (peers)
packages/contracts/src/search.ts               # search.index.products_synced
packages/modules/catalog/src/backend/{index.ts,services/product-page-revalidation.ts}
# Phase 9a (R-23):
packages/contracts/src/{product-visibility,catalog,quote-requests,errors}.ts
packages/modules/product_visibility_rules/src/{manifest.ts,i18n/*,backend/services/admin-visibility-scope.ts}
packages/modules/orders/src/{manifest.ts,backend/index.ts,backend/routes.ts}
packages/modules/orders/src/backend/services/{admin-product-visibility.ts (new),order-creation-admin-service,order-reorder-service,order-clone-to-quote-service}.ts
packages/modules/quote_requests/src/{manifest.ts,backend/index.ts,backend/commands/quote-request-admin-commands.ts}
packages/modules/quote_requests/src/backend/services/{admin-product-visibility.ts (new),rfq-admin-service.ts}
packages/modules/catalog/src/backend/services/{admin-product-visibility,catalog-admin.service}.ts   # marker on rows
packages/admin-kit/src/components/{product-picker/ProductPicker.tsx,product-browser/{ProductBrowserDialog,types,product-browser-api}.ts*}
packages/modules/quote_requests/src/admin/pages/{RfqCreatePage,RfqDetail}.tsx
packages/modules/orders/src/admin/pages/OrderCreatePage.tsx   # refusal names lines
# Phase 9b (R-24):
packages/contracts/src/{product-scopes,carts,quote-requests}.ts
packages/modules/catalog/src/backend/services/{product-availability.service,product-availability.sql}.ts
packages/modules/product_visibility_rules/src/backend/{index.ts,services/product-rule-governance.ts}
packages/modules/carts/src/backend/services/{cart-service,cart-availability,cart-minimums,cart-approval-service}.ts   # cart-conversion-service unchanged (9b-C3 resolved)
packages/modules/orders/src/backend/{routes.ts,services/{order-service,placement-minimums,order-creation-admin-service}.ts}
packages/modules/quote_requests/src/backend/services/rfq-service.ts
# Block 9a-3 (R-25):
packages/contracts/src/{product-visibility,admin-users,admin}.ts   # + a doc-comment hunk in quote-requests.ts (QuoteRequestCommandPort)
packages/modules/quote_requests/src/backend/services/{command-port-operator,quote-request-command-port}.ts
packages/modules/api_keys/src/{manifest.ts,backend/{index,plugin,routes}.ts,backend/services/api-key-service.ts}
packages/modules/api_keys/src/admin/pages/{ApiKeysPage,ApiKeyCreatePage}.tsx
packages/modules/admin_users/src/{manifest.ts,backend/{index,plugin,routes.admin}.ts}
packages/modules/admin_users/src/backend/services/{impersonation-service,admin-user-ports}.ts
packages/modules/customers/src/backend/routes.admin.ts          # impersonate pre-handler before the customer lookup
packages/modules/customers/src/admin/pages/CustomerDetail.tsx
packages/admin-kit/src/lib/auth.tsx                              # useAuth().productVisibilityRestricted
packages/modules/_i18n/{src/manifest.ts,i18n/{en,pl}.json}       # FORBIDDEN tokens + sentences
packages/modules/product_visibility_rules/src/{backend/services/visibility-config.service.ts,admin/{lib/labels.ts,components/RolesSection.tsx}}
packages/modules/product_visibility_rules/i18n/{en,pl}.json      # roleWarning.* only
```

**Structure Decision**: one new module package beside its peers under `packages/modules/`;
every other change is a seam in the owner of the surface it narrows.

## Design overview (details in research.md)

1. **Catalogue price** (FR-001 – FR-007, RQ-1 A) — `price_lists` gains
   `catalogueReferencePricePort` (capability port beside `pricingService`): `resolve` runs
   `BookPricing.resolve` over a fixed profile whose books are the currency's base book plus the
   designated book (the CATALOGUE tier restricted to that book; BASE stands where it is silent —
   OQ-1 b), per product **and per variant**, quantity 1, no buyer, now; `designationStatus` answers
   in force or why not (`not_found`, `currency_mismatch`, `not_regular`, `audience_restricted`,
   `not_on_channel`, `not_active`, `outside_schedule`) — RQ-1 A's set, extending
   `namedBookPublishability` (`price_lists/backend/services/book-pricing.ts:682`) by the regular-type
   check. An identity test holds it equal to `resolveLinePrices` for a guest on a channel whose only
   everyone book is the designated one (R-4).
2. **Flags at list scale** — module tables `product_catalogue_prices` and
   `variant_catalogue_prices` (rows only where a price exists; `has_positive`), per currency and
   **generation**. Refreshed by marks (targeted) and generations (whole currency); the designated
   book's in-force window is evaluated **at request time** (R-5, R-6).
3. **Admin scope** — `resolveScope(adminUserId)` → unrestricted | restricted(conditions) |
   no-category (fail-closed, FR-023); `productPredicate`/`variantPredicate` return SQL over the
   module's own tables for `catalog` to embed (R-7).
4. **Website rule** — a pure evaluator over (status, archived, boolean/choice attribute values,
   product-level flags); a worker computes desired membership per governed channel and applies the
   diff with the governor token (R-9, R-10, R-11).
5. **Admission** (FR-059) — automatic writers skip governed channels; a `beforeCommit` command
   hook on catalog's reactivation and restore removes governed memberships in the same transaction;
   the worker re-admits within 5 min (R-11).
6. **Search index queue** (FR-061, SC-005; owner 2026-11-30) — `search` marks product ids in a
   Redis pending set instead of upserting inside the event dispatch; a `search.index_sync` worker
   drains 500 at a time through a batched `SearchIndexer.syncProducts` (one add and one delete task
   per channel per batch), one drainer, claim before read, so the last state read is the last
   written; full Meilisearch errors logged; inline where the composition has no queue connection
   (the test harness). After a drained stretch `search` announces `search.index.products_synced`
   and `catalog` drops the listings tag for governed channels (R-21 amended) (R-22).

### Timing per change kind (FR-060 – FR-062; OQ-A)

| Change | Admin read filtering | Governed channel |
| --- | --- | --- |
| Category, condition, role mapping, user's role | next request (read at request) | rule's price conditions are categories-independent; n/a |
| Designated book enters / leaves its schedule window, or is deleted / unbound / re-audienced / deactivated | next request (`designationStatus` read per request) | delayed job at the boundary; ≤ 5 min |
| Designation changed to another book or channel | the currency contributes **no** condition until its new generation is built (≤ 150 s, fail closed — TM-7 (4), FR-060 as amended by OQ-A) | the rule keeps evaluating the previous generation until the swap (Q2 A: no drop / re-add), then the products whose flags changed follow ≤ 5 min |
| Price row on the base or designated book (product / variant row) | ≤ 60 s (p95 ≤ 5 s) — FR-062 as amended by OQ-A | ≤ 5 min |
| Catalogue-wide row (all / category / attribute) on the designated book; category membership or attribute value that a row selects by | ≤ 150 s (FR-062) | ≤ 5 min |
| Order / quote **line** checks (gated phase) | **live** through the engine: exact, next request (R-8) | n/a |
| Storefront search index after a governed membership change (R-22) | n/a | memberships committed by the apply (≤ 60 s target at 34 288); search / type-ahead show admitted products after the index catch-up (≤ 4 min target, seconds for one product); evicted products never shown meanwhile |

## Phases 9a / 9b — design (2026-12-02; research R-23, R-24)

### Where each check lives

| Surface | Check | Where (as built; re-measured after the master merge, before the squash) | `items.<i>` = |
| --- | --- | --- | --- |
| Admin order create (FR-037) | `assertLinesInCategory` | `OrderCreationAdminService.create` (`order-creation-admin-service.ts:147`): `assertOrderLinesInCategory` (`:214`) **before** `assertNoArchivedProducts` (`:218`), before anything is written; it then places through `OrderService.placeOrder` directly (`:340`), not through `orderCommandPort`. Route `orders/backend/routes.ts:859` (its only caller — the API-key intake places orders itself and is unchanged) | `body.items` index |
| Admin order preview (FR-039) | same refusal | route `routes.ts:879`, after `assertCustomerInScope` (`:890`), at `:893-896`, before price and membership reads | `body.items` index |
| Admin reorder (FR-039) | same, per variant | `OrderReorderService.reorder` (`order-reorder-service.ts:75`) after `loadArrangedOrderLines` (`:110`), check at `:114`, with the required option `lineCheck: OrderLineCheck` (`{ kind: 'admin', adminUserId }` from the admin route `routes.ts:1498`/`:1515`, `{ kind: 'buyer' }` from the buyer route `:1476`/`:1491`) | order line in display order |
| Admin clone-to-quote (FR-039) | same, per variant | `OrderCloneToQuoteService.clone` (`order-clone-to-quote-service.ts:66`) after `loadArrangedOrderLines` (`:90`), check at `:106`, with the required `CloneOptions.lineCheck` (admin route `routes.ts:1523`/`:1533`; buyer route `:1540` passes `{ kind: 'buyer' }` at `:1563`) | as reorder |
| Operator quote create (FR-041) | all lines | in `makeCreateOnBehalfCommand` (`quote-request-admin-commands.ts:717`), check at `:805`, before numbering | `body.items` index |
| Operator quote modify (FR-041, FR-042, Q2, Q4) | unpaired lines (incl. `splitFromId`), and paired lines whose variant changes — each judged on the variant it will be **stored** with | in `makeModifyQuoteRequestCommand` (`:464`) after `pairLines` (`:524`), check at `:548`, before `planLineGrouping` (`:561`) and `em.remove(existing)` (`:567`) | `body.items` index |
| Quote share (Q1) | none | `quote_request.share` untouched | — |

- **Same refusal everywhere**: `assertLinesInCategory` raises `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`,
  `details = [{ path }]` (contracts/ports.md §1, events-and-errors.md §2). The system scope is
  **named**, never inferred from a missing administrator id (`AdminLineCheckOperator`,
  `QuoteRequestOperator` `kind`; security review 3a). On `quoteRequestCommandPort` an API key, a
  worker or another system context is the named system scope; an administrator, an impersonating
  one included, is checked as that real administrator; a customer context that is not an
  impersonating administrator is refused `403 FORBIDDEN` before anything is read (FR-095, D3 — block
  9a-3); an administrator context with no id fails.
- **Not a command hook**: neither quote action is hookable, and a hook would run after numbering
  and after the rows are replaced. PVR's `dependencies` do not reach `quote_requests`, so boot would
  refuse it. 9a adds no hook, so **no `commandHookOrder` entry** is needed. PVR's hooks stay the six
  catalog reactivation hooks (`PVR/backend/index.ts:287-294`). (R-23 decision 2.)
- **Wiring**: a module-local shell in each consumer over `createDegradingAdminProductVisibility` with
  the presence probe, as in `inventory/backend/services/admin-product-visibility.ts`. Each consumer
  gets a `degrades-without` entry in its manifest.

### Marker (FR-040, FR-043, Q3)

- **Server**:
  - `noFixedPrice?: true` on the admin product list rows and the product detail, for restricted
    callers only. It comes from the port's flags read (`noFixedPrice(scope, ids)`), the generation
    the list is narrowed by.
  - `noFixedPrice?: true` on the admin quote line (`quoteRequestItemSchema`, admin replies only),
    live through `checkLines`. It is the product fact, regardless of the line's price.
- **Screens**:
  - `ProductPicker` and `ProductBrowserDialog` show the marker only with the host prop
    `showNoFixedPriceMarker`. Only `RfqCreatePage.tsx` and `RfqDetail.tsx` pass it.
  - On a quote line, the marker shows only while the line has no agreed price above 0: on the create
    page from the picked item's field, on the detail page from the line projection. It hides as soon
    as a price above 0 is typed.
  - It is a neutral badge, worded and styled apart from 192's unpriced-line note
    (`rfqCreate.line.priceMissing`) and from the `QUOTE_INCOMPLETE` share refusal. It never disables
    the share.
  - Texts are fixed: en "no fixed price", pl "brak ustalonej ceny".
- **Variants**: no quote screen offers a variant chooser (verified in both pages). The variant half
  of FR-040 is held by the server: the narrowed `/variants` route of Phase 5a, and the per-variant
  refusal. The per-variant marker reaches the screens through the line projection.
- **Refusal on screens**: `OrderCreatePage.tsx`, `RfqCreatePage.tsx` and `RfqDetail.tsx` map
  `details[].path` `items.<i>` to the line rows they sent and mark them. The translated sentence is
  shown once. The order create page keeps the form usable when the preview answers the refusal.

### Sales-team allowance (FR-090, FR-091, N1, H2 A — R-24)

`catalog`'s `filterAvailable` gains `ProductAvailabilityScope.admitRuleExcluded?: true` (ports.md
§6). For the ids today's rule drops, catalog asks `excludedOnlyByRule` and re-judges those ids
without the membership clause, with the **channel-row** status only (never per-language). The
window, audience, archive and delete still apply: "as if the product were on that channel".

**Re-measured after the merge** of `origin/master`, before the squash (research R-26). Master made order
placement one Command (`order.place`, issue #1887): `OrderService.placeOrder` (`order-service.ts:1928`)
now builds `makeOrderPlaceCommand` (`:2034`) and runs everything from the basket read to the cart's
completion inside its `write` (`:2037`). The allowance plugs in **inside that `write`**, not around
the Command, and adds nothing to the `order.place` hook data or outbox. Every other 9b seam was
untouched by the merge; only the line numbers below moved (most of them by this branch's own 9a
work). The callers set the flag on these paths only:
- **basket reads and approval** of lines carrying `quoteRequestId`: the cart view
  (`carts/backend/routes.ts:521`, `availableRecords`) and submit-for-approval
  (`cart-approval-service.ts:206-221` → `assertCartMeetsMinimums`, `cart-minimums.ts:367`, whose
  `availableOnly` is read at `:395`). Only the accepted-quote seeding writes `quoteRequestId`:
  `seedBasketFromApproved` (`rfq-service.ts:1238`) → `replaceItemsForCustomer`
  (`rfq-service.ts:1353`, stamped at `cart-read-port.ts:150`), from the buyer's convert-to-order
  (`rfq-service.ts:1205`, `:1212`) and the admin `prepare-customer-basket`
  (`rfq-admin-service.ts:785`, `:797`). The seeding itself has no channel filter. In the cart view an
  admitted line reads available and is judged on its minimums, but gets **no product link**: the
  slug and effective URL key stay computed over today's set, because the product URL still answers
  404 (FR-051);
- **placement and the checkout total preview**, for lines bound to the **vouched** source quote.
  The vouch (`#vouchedQuoteRequestSource`, `order-service.ts:1803`, issue #167) runs today **after**
  the availability read (`readBasketCatalogue` + `availableOnly`, `:2207-2213`; vouch `:2222`;
  commitment `#quoteCommitmentRefusal` `:1732`, called at `:2234`). 9b moves the vouch **before** the
  availability read inside the same `write`. That keeps the lock order the method documents at `:1791-1802` (the
  request's advisory lock first, then the `stock_levels` row locks; the catalogue read takes no row
  lock: its reads, and `#namesAt`'s, are `catalog` port reads off the placement transaction).
  The admitted ids are the products of the lines whose `quoteRequestId` (`CartItemRecord`,
  `contracts/src/carts.ts:934`) equals the vouched
  `sourceQuoteRequestId`, asked a second time with the flag; every other line is judged as today. The
  total preview (`previewTotal`, `:1514`) reads availability at `:1638-1644` before its lock-free
  twin `#previewedQuoteRequestSource` (`:1655`); it is reordered the same way;
- **admin order create**: the working basket's `addItems` (`order-creation-admin-service.ts:332`),
  where the option reaches `#resolveLine`'s availability read (`cart-service.ts:1057`). That is the
  **only** availability read inside `addItems`: the batch minimums (`#judgeBatch`, `:806`) re-use
  the products `#resolveLine` vetted and read only `effectiveOrderRules`, which reads channel-scope
  rows with no membership clause (`product-availability.service.ts:377`). Plus the `placeOrder`
  option `admitRuleExcluded: true` (`:340`, beside `atChannelDefaultLanguage` at `:359`);
- **admin preview** (`orders/backend/routes.ts:1001-1021`: `filterEntityIdsInChannel` `:1003`,
  `filterAvailable` `:1015`, `inChannel` `:1021`);
- **the operator's clone-to-quote**: `OrderCloneToQuoteService.clone` (`:116`) passes an explicit
  `createForCustomer` option, which reaches `#acquirableProductsById` (`rfq-service.ts:275`,
  `filterAvailable` `:299`) from the create path (`:592`) only. That helper has two other callers
  (the buyer's modify `:738` and resubmit `:951`), which never pass it.

**Where the option may live** (security, checkpoint 3c):
- `admitRuleExcluded` on placement is an option of `OrderService.placeOrder`'s **internal** options
  only (`order-service.ts:1937-1987`, like `atChannelDefaultLanguage`). It is **never** a field of
  the published `OrderPlaceOptions` (`contracts/src/orders.ts:1939`) or `OrderPlacementPort`, and
  `OrderCommandService.place` (`order-command-port.ts:187`) never forwards it. So no in-process
  caller of `orderCommandPort.place` can ask for it.
- It is **never derived** from the placement's `origin`: an impersonating administrator on the buyer
  checkout is `on_behalf` too, and acts as the customer (FR-097, 9b-C2).
- On `createForCustomer` it is an explicit option of `CreateForCustomerOptions`
  (`contracts/src/quote-requests.ts:1527`). It is **never derived** from `minimums: 'warn'` or from
  an operator actor, because the admin quick-order build creates through the same method with
  `minimums: 'warn'` (`quick_order/backend/services/quick-order-build-service.ts:236`).

Admin reorder and the quote basket seeding (`seedBasketFromApproved`) have no channel filter today,
so they need no change; their cases are tests. Reorder re-prices through `repriceLinesForCustomer`
(`cart-service.ts:1493`), which reads prices and no membership; the no-filter ruling is the comment
at `order-reorder-service.ts:127`. T091 composes the stored-channel-status reader into
`ProductRuleGovernance`, which until then fails closed (`product-rule-governance.ts:51`).

**Not changed, noted for the product owner**: the operator quote create still warns
`PRODUCT_UNAVAILABLE_IN_SCOPE` for a rule-excluded line (`rfq-admin-service.ts:926-942`,
`onBehalfWarnings`). The warning is advisory and FR-091's list does not include operator quote
create, so 9b leaves it. Answered by the owner as **D20** (item 7): left as it is.

**Owner answers for 9b — all resolved 2026-12-02** (research R-24; spec.md *Session 2026-12-02*):
- **9b-C1** — resolved: the window and the audience still apply to a rule-excluded line; only the
  website rule is bypassed.
- **9b-C2** — resolved: a customer's checkout of an operator-**reordered** cart does not keep a
  rule-excluded line, as today. The exception is the accepted-quote conversion only.
- **9b-C3** — resolved: the buyer's `POST /cart/from-quote-request/:id` is not an accepted-quote
  conversion, as today. The accepted-quote conversion is `seedBasketFromApproved`.
The tasks were written to these answers, so no task changes.

### Test strategy

| Level | Files |
| --- | --- |
| Unit | `CON/product-visibility.test.ts` (shell: absent / system / unrestricted never call the port); `PVR/backend/services/admin-visibility-scope.test.ts` (`assertLinesInCategory` details shape, order, fail-closed `no_category`; `noFixedPrice` flags read); `PVR/backend/services/product-rule-governance-port.test.ts` (N1 reader composed); `quote_requests/backend/commands/quote-request-admin-commands.test.ts` (which indexes are checked: unpaired, by-id variant change, `splitFromId`, unchanged paired) |
| Contract | `BT/contract/catalog/no-fixed-price-field.contract.test.ts` (list row, detail, quote line; absent for unrestricted — SC-003); `BT/contract/catalog/availability-admit-rule-excluded.contract.test.ts` (flag off ⇒ identical answer; on ⇒ only rule-excluded ids added; per-language inactive ignored; audience / window / channel-row inactive still refused) |
| Integration | `BT/integration/orders/admin-order-visibility.test.ts`, `BT/integration/quote_requests/visibility-lines.test.ts`, `BT/integration/product_visibility_rules/off-state.lines.test.ts`, `BT/integration/carts/quote-conversion-rule-excluded.test.ts` (shares first through `BT/helpers/quote-request-share.ts`), `BT/integration/orders/admin-order-rule-excluded.test.ts`; regression: `BT/integration/quote_requests/same-product-lines.test.ts`, `BT/integration/carts/cart-read-equals-placement.test.ts`, `BT/contract/carts/cart-conversions.contract.test.ts` |
| Component | `admin/test/kit/kit-pickers.test.tsx`, `admin/test/kit/kit-product-browser.test.tsx` (marker prop), `admin/test/modules/quote_requests/{RfqCreatePage,RfqDetail}.no-fixed-price.test.tsx`, `admin/test/modules/quote_requests/RfqDetail.visibility-refusal.test.tsx`, `admin/test/modules/orders/OrderCreatePage.visibility-refusal.test.tsx` |

### Blocks (built and reviewed separately; one builder, in order)

| Block | Tasks | Review | Why separate |
| --- | --- | --- | --- |
| **9a-1 Line checks (backend)** | T080a, T080, T083, T081, T081a, T082, T084, T088 | checkpoint 3a: independent code, security (TM-15 details, the system scope named and never inferred from a missing id) and QA review, on a model other than the author's | the commercial guard; no UI |
| **9a-2 Marker and refusal on screens** | T085, T085a, T085b, T086, T087, T087a, T087b | checkpoint 3b: + designer | UI plus two additive read fields; depends on 9a-1's port shell |
| **9a-3 Restricted-role refusals** (FR-095 – FR-103, 2026-12-03) | T118 – T134 | checkpoints 3d-1 (backend), 3d-2 (+ designer), then acceptance | closes the two ways around 9a-1's checks; after 9a-1 (met). **May run in parallel with 9a-2** as its own stream in a separate checkout: its code files are disjoint from 9a-2's (§ *Parallel builders*); the shared files are the generated artefacts and the release / docs files, serialised as stated there |
| **9b Sales-team allowance** (9b-C1 – C3 answered 2026-12-02) | T089, T090, T091, T091a, T092, T093, T093c, T093a, T093b | checkpoint 3c: independent security (no buyer path admits; quote origin vouched) and QA review, on a model other than the author's | touches `orders/backend/routes.ts` and the services 9a-1 edits, so it is **not** a parallel stream to 9a-1. It may run beside 9a-2, which owns no file of 9b, only in a separate checkout and after 9a-1 has merged into the branch |
| **9c Admin quick order on behalf** (R-26; owner D19, FR-104; **gate met**, `analysis.md` round 7) | T135 – T138a | checkpoint 3e: independent security, QA and code review on a model other than the author's, plus `endora-commerce-designer` for T138a | `quick_order` only (plus its manifest and docs). Disjoint from 9b's files, so it may run as its own stream in a separate checkout; the generated artefacts and release / docs files are serialised as in § *Parallel builders* |

## Block 9a-3 — design (2026-12-03; research R-25; FR-095 – FR-103, US5, SC-010)

### Where each refusal lives

| Requirement | Where | When (relative to the route) | Answer |
| --- | --- | --- | --- |
| FR-095 customer context on `quoteRequestCommandPort` | `quote_requests/backend/services/command-port-operator.ts`, called **first** in every method of `quote-request-command-port.ts` (before the body parse and the `source` check) | before anything is read or written; whatever the state of `product_visibility_rules` (P3) | `403 FORBIDDEN`, no `details`, platform sentence |
| FR-095 impersonating administrator on the port | same: `actorAdminUserId` is `impersonation.realAdminUserId` (`platform/src/commands/actor.ts:28-34`) | — | judged as that real administrator (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` as on the admin route) |
| FR-096 API key / worker / system on the port | same: the named `{ kind: 'system' }` | — | no check (unchanged) |
| FR-098 API key create | first statement of `ApiKeyService.create` (`api_keys/backend/services/api-key-service.ts:86`) | after `requireAdmin('integrations:manage')` and the body schema; before the scope ceiling and the binding lookups | `403 FORBIDDEN`, `details = { reason, code: 'product_visibility_restricted_api_key_create' }` |
| FR-099 impersonation, organisations route | `ImpersonationService.start` (`admin_users/backend/services/impersonation-service.ts:58`), after the caller's own checks (`:76-81`) | after `requireAdmin('customers:impersonate')`; before `findInOrganization` / `findById`, audit, reason row, session | `403 FORBIDDEN`, `details = { reason, code: 'product_visibility_restricted_impersonation_start' }` |
| FR-099 impersonation, customers route | new pre-handler on `POST /api/v1/admin/customers/:id/impersonate` (`customers/backend/routes.admin.ts:461`): `[requireAdmin, refuseRestrictedImpersonationStart, requireCustomerId, requireCustomerExists]`, calling `impersonationPort.assertMayStart` | before the id shape check and the existence lookup, so unknown, malformed, deleted and existing ids answer alike (P2) | same as above (one raise site in `admin_users`) |

- **Restricted** means `narrowsAdminProducts(scope)`: `restricted` or `no_category` (R-25 decision 2),
  read through `createDegradingAdminProductVisibility` with the presence probe. Absent / off ⇒
  `system` ⇒ nothing refused. A failure while present is not caught.
- **Reason and sentences** (R-25 decision 5): `details.reason = 'product_visibility_restricted'` is the
  stable reason a client branches on; `details.code` is the sentence token the envelope looks up under
  `errors.FORBIDDEN.<token>` in `_i18n`'s bundle (`core` on the client). The spec's dotted sub-keys
  are spelled with `_` because a token may not contain a dot (`check-error-translations.ts:963`);
  texts are P1's verbatim. *Spelling to be confirmed by the product owner.*
- **Not revoked, not ended** (D7, D8): nothing touches existing keys or running sessions. The
  residual window is the impersonation session's lifetime: `auth` `SESSION_TTL_SECONDS` = **30
  days**, fixed at creation; a role change does not end it (R-25 decision 8).
- **Logged, not audited**: each refusal writes one `warn` log line (no category, no target id); no
  audit entry, as for the routes' other refusals (R-25 decision 4).

### Admin UI (FR-102) and the overview (FR-103)

- `GET /api/v1/admin/me` gains `productVisibilityRestricted?: true` (present only for a restricted
  caller while the module is present); `useAuth()` exposes it as a boolean (R-25 decision 6). A
  failure of that one read is logged and the field omitted, so sign-in never depends on the optional
  module; the refusals themselves never catch.
- **Disabled actions** (D16): "New API key" on `ApiKeysPage.tsx` (and the submit on
  `ApiKeyCreatePage.tsx` when opened by URL), and "Impersonate" (`detail.action.impersonate`) on
  `CustomerDetail.tsx`. Each is focusable with `aria-disabled="true"`, does nothing when activated, and
  has a short hint **always visible beside it**, linked by `aria-describedby`: `core`
  `apiKeys.create.restricted.hint` and `customers` `detail.impersonate.restricted.hint` (en, pl). No
  hover text. FR-100's sentence is only the server refusal's message and the stale-screen fallback.
  While restricted, the create form's fields are disabled and the empty key list offers no create
  action. List and revoke of keys and every other customer action are unchanged.
- **No organisation-screen action exists** as of block 9a-1 (R-25): the organisation half of FR-102 has
  no surface. Raised to the product owner; the designer confirms at checkpoint 3d-2.
- **Stale screen**: a `403` whose `details.reason` is `product_visibility_restricted` shows the server's
  translated sentence (`error.message`) on both screens, not the generic permission text.
- **Overview** (FR-103): `productVisibilityRoleWarningSchema` gains `integrations_manage` and
  `customers_impersonate`, set by `VisibilityConfigService.overview` beside `audit_logs_read` for
  `mapped` / `sees_no_products` roles; rendered per role by `RolesSection.tsx`.

### Test strategy (9a-3)

| Level | Files |
| --- | --- |
| Unit | `quote_requests/backend/services/{command-port-operator,quote-request-command-port}.test.ts` (extend); `CON/product-visibility.test.ts` (`isRestrictedAdmin`); `api_keys/backend/services/api-key-service.product-visibility.test.ts` (new); `admin_users/backend/services/impersonation-service.product-visibility.test.ts` (new); the overview warnings in `BT/integration/product_visibility_rules/configuration.test.ts` (extend, where `audit_logs_read` is tested) |
| Contract | `BT/contract/admin_users/admin-me-product-visibility.contract.test.ts` (new); OpenAPI baseline |
| Integration | `BT/integration/quote_requests/command-port-callers.test.ts` (new: US5-7, US5-8, US5-9 port half); `BT/integration/api_keys/product-visibility-refusal.test.ts` (new: US5-1, 2, 4, 5, 6); `BT/integration/admin_users/impersonation-product-visibility.test.ts` (new: US5-3, 4, 5, 13, both routes, P2); `BT/integration/orders/restricted-bypass-regressions.test.ts` (new: US5-9 intake half, US5-10) |
| Component | `admin/test/modules/api_keys/ApiKeysPage.product-visibility.test.tsx`, `admin/test/modules/customers/CustomerDetail.product-visibility.test.tsx`, a case in `admin/test/modules/product_visibility_rules/ConfigurationPage.test.tsx`, an `useAuth` case under `admin/test/kit/` |

### Open for the product owner

Block 9a-3 was gated on `endora-commerce-product-owner` analyze; analyze round 6 (2026-12-03, `analysis.md`) is
clean, so the block may start. The four items below were answered on 2026-12-03 (spec.md
*Session 2026-12-03*, D11 – D14) and FR-100, FR-102, US5-1, US5-3, US5-11 and US5-13 amended:

1. **Token spelling** (R-25 decision 5) — **resolved, D11**: the wire spelling
   `details = { reason: 'product_visibility_restricted', code:
   'product_visibility_restricted_api_key_create' | 'product_visibility_restricted_impersonation_start' }`
   is confirmed; no envelope change. T122 – T125 and T129 – T130 are no longer gated.
2. **Organisation screens** (FR-102, US5-11) — **resolved, D12**: no organisation screen has the
   action; FR-102 covers the customer detail's "Impersonate" and any later Admin UI entry that starts
   an impersonation. T129 is no longer gated; the designer still confirms at 3d-2.
3. **D8 window figure** (R-25 decision 8) — **resolved, D13**: up to **30 days**, kept and
   documented with the remedy (deactivate the administrator or reset their password). No separate
   change.
4. Spec wording `audit_logs:read` — **resolved, D14**: the spec now writes `audit_log:read`.

**Open after the master merge (2026-12-04, research R-26) — answered by the owner on 2026-12-04**
(spec.md *Session 2026-12-04 — owner answers after the master merge*, D18 – D21): item 5 **A**
(D18), item 6 **A** (D19; spec FR-104, US5-14 – US5-18, and FR-037 / FR-039 / FR-041 / FR-088 /
FR-101 amended), item 7 **leave it** (D20; FR-091), item 8 **confirmed** (D21; FR-090, US4-10).
The text below is kept as the record of the question. Each needed the owner because it changes or
confirms the scope of FR-037 / FR-039 / FR-041 / FR-096. Each had a recommended default.
- Items 6 and 7 do not block block 9b. Item 6's files (`quick_order`) are disjoint from 9b's.
- Item 5's option B, if chosen, edits T093's files (`order-command-port.ts`, the placement `write`),
  so it would be built after T093 in the same stream.
- An answer that adds scope (item 5 B, item 6 A or B) follows the Spec Kit order before it is built:
  1. `endora-commerce-product-owner` amends spec.md (FR-037 / FR-039 / FR-041 / FR-088, and FR-101's
     upgrade-note list);
  2. analyze is clean on the amended plan and tasks.

5. **Answered — A (D18)**: accepted and documented, no code change; FR-088's row and TM-20; the
   follow-up for caller rules is an open item outside this spec (tasks.md § *Open items outside this
   spec*).
   **`orderCommandPort.place` called by an administrator without an impersonation** (R-26
   decision 1; threat model TM-20). The port places a basket's lines with no visibility-category
   check under any caller. Its only in-tree caller is the buyer's one-click; admin order create calls
   `OrderService.placeOrder` itself after its FR-037 check. Options:
   - **A (recommended)**: accept and document. No shipped route reaches it as an administrator. The
     lines come from a basket, so the honest checks sit at the basket writers (item 6 closes the one
     unchecked admin writer). FR-088's documentation names the port with "the caller is the gate".
     Follow-up issue: caller rules for `orderCommandPort.place` and `cartWritePort` on the pattern of
     FR-095.
   - **B**: in this spec, one task: `OrderCommandService.place` hands `placeOrder` an internal
     `lineCheck`. For an `admin` actor without an impersonation, the basket's lines are checked
     against that administrator's category inside the placement `write`, before the first side
     effect: `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, `items.<i>` in basket order. A customer and an
     impersonating administrator stay as today (the buyer, FR-097). System and API-key callers stay
     unchecked (FR-096). Composer-facing behaviour change, listed in the upgrade note (FR-101).
     Built after T093, in the same stream (same files).
6. **Answered — A (D19)**: fixed in this spec as block 9c (spec FR-104, US5-14 – US5-18).
   **Admin quick order on behalf** (`POST /api/v1/admin/quick-order/import` and `/build`, the
   "Quick order on behalf" screen; R-26 decision 2; TM-21). It is shipped, guarded by `orders:write`
   only, and no line check runs. The build writes the lines into the customer's basket (target
   `cart`), or creates a quote request for the customer through `createForCustomer` (target
   `quote_request`). The import recognises a hidden product's SKU and returns its ids. These are the
   counterparts of admin reorder (FR-039) and operator quote create (FR-041), which are checked, and
   of the products import TM-9 refuses. Options:
   - **A (recommended)**: in this spec, as block 9c (tasks T135 – T138a). Chosen as D19; gate met (`analysis.md` round 7).
     - **Build**: every line checked against the administrator's category before the target module
       is asked, for both targets. The answer is `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with
       `items.<i>`, and nothing is written.
     - **Import**: a hidden product's or variant's SKU is rejected as `product_not_found`, exactly
       as an unknown SKU.
     - `quick_order` gains a `degrades-without` edge on `product_visibility_rules`. With the module
       off or absent, behaviour is as today.
   - **B**: refuse both routes outright (`403`) for a restricted administrator, like FR-098. This is
     simpler, but it removes a working tool from a sales representative whose lines are all
     visible.
   - **C**: accept and document as a known gap.
7. **Answered — leave it (D20)**: FR-091's list stays closed; the warning stays advisory.
   **Operator quote create's availability warning** for a rule-excluded product (R-26 decision 4).
   Today `onBehalfWarnings` flags the line `PRODUCT_UNAVAILABLE_IN_SCOPE`, although FR-090 keeps it
   through conversion. **Recommended: leave it.** FR-091's list is closed, and the warning is
   advisory and refuses nothing. Alternative: pass the 9b flag there so the warning disappears for
   rule-excluded lines.

8. **Answered — confirmed (D21)**: FR-090 and US4-10 now say it.
   **Product-owner confirmation (not a scope change), block 9b**: in the buyer's cart view, a line
   kept by FR-090 reads **available** and is judged on its minimums. It carries **no product link**
   (no slug or URL key), because its product page still answers 404 (FR-051). **Recommended:
   confirm.** The alternative, a link that leads to a 404, is worse. This refines the cart half of
   FR-090 and US4-10 and is a buyer-visible state, so the product owner confirms it before T092 is
   built.

The products import's dry run (master D-300.95, `specs/193-admin-form-extensions/`) needs no owner
answer: R-26 decision 3 confirms the merge's resolution.

### Block 9a-3 checkpoints

| Part | Tasks | Review gate |
| --- | --- | --- |
| **9a-3a Refusals (backend)** | T118 – T127 | **checkpoint 3d-1**: independent code, security and QA review in parallel, on a model other than the author's. Security: refusal before any target lookup (P2, identical bodies), no category or mapped / fail-closed hint in `details` or message, customer refusal before the parse, impersonation judged as the real administrator, no catch around the scope read, the two `degrades-without` edges |
| **9a-3b Screens and overview** | T128 – T131 | **checkpoint 3d-2**: the same three reviews, plus `endora-commerce-designer` (disabled-with-reason pattern, keyboard and screen-reader reach, pl text fit, no organisation-screen action) |
| **9a-3c Docs and release** | T132 – T134 | `endora-commerce-product-owner` acceptance of FR-095 – FR-103, US5-1 – US5-13 and SC-010; independent code review on the changesets and upgrade note |

## Sequencing and spec 192

- Phases 1 – 8 (catalog/price/role/rule side and its admin UI) start now.
- **Phases 9a and 9b were gated on spec 192** (issue #1901): `quote_requests` line refusals, the admin-kit
  product browser / picker variant narrowing and marker, and the `orders` create / preview / reorder /
  clone-to-quote checks. **Gate released:** spec 192 (PR #2009) merged to `master` on 2026-11-30 and this branch
  merged it (`master` `ba325b30f`). The re-measurement and what 192 changed for 9a/9b (new `quote_request.share`
  write, unpriced operator lines and `QUOTE_INCOMPLETE`, shared-only cart conversion, moved line numbers) are in
  the *Gate met* note at the head of Phase 9a in tasks.md. The earlier early-release deviation for T080 – T081
  is moot. Phase 9b needs the 192 re-measurement of `cart-conversion-service.ts` (done in that note).
- Cross-reference (2026-12-02): `193-admin-form-extensions` D-300.36 is amended with this branch. `product.scopes.update` is hookable (T049's reactivation hook) and the bulk edit's channel status is the rule-check-only `product.bulk_update.scoped_status`.
- Re-measured 2026-12-02 (before the squash): the line numbers in § *Phases 9a / 9b — design* and tasks.md are
  current.
- **Upstream drift (2026-12-02, `git fetch`)**: `origin/master` is **177 commits** past `ba325b30f8`.
  - Of the files 9a / 9b edit, only these changed:
    - `orders/backend/index.ts` and `plugin.ts` (186 T107 removed the deprecated `orderTransitionPort`;
      9a's wiring touches the same file);
    - `packages/contracts/src/{catalog,product-scopes,errors}.ts` (deprecated ports removed and new
      codes; 9a / 9b add fields there).
  - Unchanged: `quote_requests` (one comment line in `quote-request-notification.entity.ts`),
    `carts`, `orders/backend/routes.ts` and its services, admin-kit picker / browser.
  - The same removal (`5dce90d8e2`) deletes `CatalogProductScopeWritePort`. This branch's T070 code
    and four PVR integration tests still reference it (`catalog/backend/index.ts`,
    `catalog-write-ports.ts`, `scoped-values-import.ts`, `backend/test/integration/product_visibility_rules/{admission,pending-admission-values,pending-admission-restricted,off-state.governance}.test.ts`).
  - 33 files are changed on both sides (registries, OpenAPI baseline, error ledger, catalog
    index / manifest / i18n, contracts).
  - **Before 9a-1 starts: merge `origin/master` into the branch** as its own step (regenerate the
    registries and baseline, never hand-merge; move the T070 writers off the removed port). It is not
    part of this plan's tasks. **Done 2026-12-02** (master `ba3d2bc255`); the
    re-check of 9a / 9b's citations is in tasks.md at the head of Phase 9a.
  - **Needs an architect ruling**: master's `specs/193-admin-form-extensions/` D-300.36 made
    `product.scopes.update` a rule-check-only writer (never hookable) because the bulk edit ran it in
    a reversible run. This branch hooks it (T049) and already moved the bulk channel status to the
    unhookable `product.bulk_update.scoped_status` (FR-113), so the merge registers
    `product.scopes.update` as a hookable writer and `product.bulk_update.scoped_status` as the
    rule-check-only one (listed in `ruleCheckActions`). That reverses D-300.36 for the single write.

**External dependency (informational)**: a separate PIM-connector spec adds a setting so the
connector stops writing an inactive channel status for products hidden in every language (relevant
under N1, R-18). This plan does not wait for it.

## Parallel builders (max 2 after Phase 4)

| Stream | Phases | Owns (exclusive) |
| --- | --- | --- |
| **A — admin reads** | 5a, 5b, 5c (+ T067, T070, T076, T085) | `packages/modules/catalog/**` (incl. `catalog-bulk-update.service.ts`), `packages/modules/price_lists/src/backend/services/price-book-reads.ts`, `packages/modules/price_lists/src/manifest.ts`; in 5c `packages/modules/inventory/src/backend/{routes.admin,prompt-tools}.ts`, `price_lists/src/backend/routes.price-books.ts` (price-history routes), `import_export/src/backend/services/adapters/products.adapter.ts`; `backend/test/{contract,integration}/catalog/visibility-*`, perf bench |
| **B — website rule** | 6, 7 | `packages/platform/src/kernel/sales-channels/**`, `packages/platform/src/kernel/ports/sales-channel.ts`, `packages/modules/sales_channels/**`, `product_visibility_rules/src/backend/{services/{product-rule-evaluator,website-rule.service,membership-governor,product-rule-governance}.ts,workers/website-rule-worker.ts}` (incl. the only writer of `website_rule_admissions`, T058), the `sales_channels` part of the FR-082 sweep (T065), `backend/test/integration/product_visibility_rules/{website-*,admission,off-state.website-rule,off-state.governance}.test.ts`, `backend/test/contract/sales_channels/governed-membership.contract.test.ts` |

**Blocks 9a-2 and 9a-3 may run as two streams** (after 9a-1, which is built), each in its own checkout:

| Stream | Block | Owns (exclusive) |
| --- | --- | --- |
| **C — marker** | 9a-2 | `catalog/**` (marker), `PVR/backend/services/admin-visibility-scope.ts`, `CON/catalog.ts`, `CON/quote-requests.ts` `quoteRequestItemSchema`, `quote_requests/backend/services/rfq-admin-service.ts`, `quote_requests/src/admin/**`, `orders/src/admin/**`, admin-kit `components/{product-picker,product-browser}/**` and the admin-kit bundle, their tests |
| **D — refusals** | 9a-3 | `quote_requests/backend/services/{command-port-operator,quote-request-command-port}.ts` (+ tests), `api_keys/**`, `admin_users/**`, `customers/src/backend/routes.admin.ts`, `customers/src/admin/pages/CustomerDetail.tsx`, admin-kit `lib/auth.tsx`, `CON/{admin-users,admin}.ts`, `CON/product-visibility.ts` (new helper, reason constant, warning enum), `_i18n` manifest and bundles, `PVR/backend/services/visibility-config.service.ts`, `PVR/admin/{lib/labels.ts,components/RolesSection.tsx}`, `PVR/i18n/*.json` (`roleWarning.*` keys), their tests |

Shared, serialised: the `QuoteRequestCommandPort` doc comment in `CON/quote-requests.ts` (stream D
edits only that comment; stream C only `quoteRequestItemSchema`), the generated artefacts (OpenAPI
baseline, `manifests:generate`, registries — the second to merge regenerates, never hand-merges), and
the release / docs files: the PVR module page (en, pl, module-local copy), `0.114.0.md` (en, pl) and
`.changeset/`. Stream D's docs (T132 – T134) and stream C's T087b are never edited at the same time:
whichever merges second re-writes *Not in this release* to the state then true (only 9b pending once
both have merged). 9b runs after 9a-1 as planned; it shares with stream D only the
`CON/quote-requests.ts` file (different hunks) and the release / docs files.

**Phase 11 (R-22) is one stream**, after T098 and before T099: it owns
`packages/modules/search/**`, `packages/contracts/src/search.ts`,
`packages/modules/catalog/src/backend/services/product-page-revalidation{,.test}.ts` and the
`catalog` subscription block in `catalog/src/backend/index.ts`,
`backend/test/integration/search/index-sync-queue.test.ts` and the T098 bench. It does not touch the
kernel or `product_visibility_rules`.

Phases 1 – 4 are one stream (foundation). Cross-stream edges (M4): T067 [A] after T063 [B];
T070 [A] after T060, T063, T066 [B]; T068 [B] after T049 [A], T058 and T070 [A] (T068's tests drive
the connector path that T070 opens). T067 (catalog bulk update passes
`onGoverned: 'refuse'`) is owned by stream A and starts after T063 (kernel option) is merged into
the shared branch. `product_visibility_rules/src/manifest.ts`, `src/backend/index.ts`,
`i18n/*.json` and the generated registries are touched by both streams: each stream appends its
own block; the second to merge regenerates (`composer:generate`, `manifests:generate`) rather than
hand-merging.

## Owner answers (2026-11-25, recorded in spec.md *Session 2026-11-25 — plan stage*)

No owner question blocks a phase: Phases 1 – 10 (H2 answered 2026-11-25; 9a / 9b clarifications Q1 – Q4 answered 2026-12-02) and Phase 11 (Q-S1 – Q-S4 answered 2026-11-30, § *Owner answers — Phase 11*). Decisions and where the plan applies them:

| Question | Answer | Plan / tasks |
| --- | --- | --- |
| OQ-A timing (FR-060, FR-062) | **A**: ≤ 60 s targeted, ≤ 150 s catalogue-wide or designation change; while a designation change applies, the currency contributes nothing for admin reads; in-force changes next request; line checks exact (SC-008) | R-5, R-17; T026 – T035 |
| OQ-B rule-excluded products on purchase paths (FR-090, FR-091) | **B**, extended by **Q3**: quote → cart conversion **and checkout / placement of that cart**, admin order create / preview / **reorder / clone-to-quote** accept a product absent from the channel only because of the website rule; the category check still applies to restricted users | R-18; Phase 9b (T089 – T093, gated) |
| OQ-C activation default (FR-076) | **A**: ships off | R-3; T002, T024 |
| OQ-D cross-references (FR-080) | **A** | T045 |
| OQ-E assistant tools, unique keys (FR-081, FR-082) | **A**; holder never named (TM-2) | T046, T048 |
| OQ-F channel status (FR-092) | **A**, with **Q1 A**: a channel status (scope level `channel`) moving to active is a reactivation; the first channel status write after admission is exempt, even inactive → active (FR-093); per-language statuses never count (H2 A) | R-11; T068, T070 |
| OQ-G self-lifting roles (FR-026) | **1**: roles holding `*`, `product_visibility:manage`, `platform.modules.activate` or `admin_users:manage` are always unrestricted and unmappable; fail-closed = unmapped `rfqs:handle` roles with none of them (amends OQ-2) | R-13; T017, T019, T021, T032 |
| OQ-H other admin read paths (FR-083 – FR-088) | table below signed off | Phase 5c (T051 – T054), T094 |
| I-2 explicit "unrestricted" target (FR-020, FR-025) | **A** | R-13; T017, T019, T071 |
| I-3 configure only while on (FR-077) | **A**: the empty window after first enable is accepted | R-3; T024 |
| I-4 values for not-yet-admitted products (FR-093) | **A**: stored, never add membership | R-11; T070 |
| Q2 designation rebuild and the website rule | **A**: the rule's price conditions keep the previous evaluation (no storefront drop / re-add); admin restricted reads stay fail-closed | R-11, R-17; T026, T059 |
| H2 which channel status counts (FR-090 – FR-092) | **A**: only the channel-row status; per-language statuses decide storefront per-language visibility only, never a sales-team path or a reactivation; FR-093 pending cells do not count | R-11, R-18; T068, T089, T090 |
| Analyze round: FR-079 rules only narrow; FR-031 aggregates; FR-033 bulk operations; FR-036 `no-store` in every module state; FR-043 pinned texts; FR-086 only the `audit_log:read` warning | recorded in spec | FR-079: T037, T055; FR-031: T037, T039, T047; FR-033: T036, T042; FR-036: T037, T039; FR-043: T085 – T087; FR-086: T021 |
| N1 stored channel status for rule-excluded products (FR-090, FR-091) | the currently stored channel status always counts, whenever it was written; per-language never | ports §2, R-18; T089, T091 |
| FR-093 writers and read (round 2) | every writer stores pending values; unrestricted admins read them | R-11; T070 |
| Release of order checks before spec 192 | **moot** — 192 merged 2026-11-30, gate released | § *Sequencing*; tasks.md Phase 9a |
| 2026-12-02 Q1 share re-checks lines? | **No**: a share changes no line | R-23 decision 2; T083 share case |
| 2026-12-02 Q2 existing vs new after a share | **192's `pairLines` decides**; refusals name `items.<i>` | R-23 decision 2; T083, T084 |
| 2026-12-02 Q3 marker vs 192 unpriced / `QUOTE_INCOMPLETE` | **Hide once priced** (> 0); stays in picker / search; never blocks a share; distinct from the unpriced state | R-23 decision 4; T085b, T086, T087 |
| 2026-12-02 Q4 variant-only change on a paired line | **Checked like a new line** | R-23 decision 2; T083, T084 |

### Owner answers — Phase 11 (R-22; answered 2026-11-30, recorded in spec.md *Session 2026-11-30*)

All four questions are answered; no Phase 11 task waits for an owner answer. The product owner wrote
the FR-061 sentence and the SC-005 wording into spec.md; the fallback wording in the last column
stays reserved for T117 (a measured miss), when it goes back to the owner.

| Id | Question | Answer | Plan / tasks |
| --- | --- | --- | --- |
| Q-S1 | FR-061 / SC-005 say "including the storefront search index within 5 minutes". After R-22 the membership commits first and the index catches up after. | **Accepted** with the proposed sentence, now in FR-061 (and SC-005): the membership commits; search index, search and type-ahead follow within the same 5 minutes, measured from the change; a product leaving the channel is never shown by search or type-ahead after its membership change commits, only facet counts may include it until the index has caught up. The plan holds it with commit ≤ 60 s + catch-up ≤ 4 min | T106 (evicted product hidden during a catch-up), T114, T117 (measures). If T117 misses 4 min after tuning: fallback wording — FR-061 *"… within 5 minutes; the storefront search index (search and type-ahead) MUST reflect a change of up to N products within M minutes of the membership change, …"* and SC-005 *"… on the storefront within 5 minutes and in its search index within M minutes …"* with N, M from the measurement — back to the owner |
| Q-S2 | Scope: R-22 queues **every** per-product index update (product create / edit / archive / delete, category rename, organisation merge via `reindexProducts`), so a new or edited product reaches storefront search after ≈ 1 – 11 s instead of before the save returns (issue #240's flow included). | **Yes**, queue all (one writer; R-22 rejected f). The delay is accepted | T108 – T111 unchanged (the `product.*`, category and `reindexProducts` rows stay) |
| Q-S3 | Residual during a catch-up: Meilisearch facet counts and the estimated total may include an evicted product (never its name, price or URL). | **Accepted** (FR-059 is about exposure; hydration and the Postgres count hold it) | R-22 *Consistency window*; T106 |
| Q-S4 | Durability: the pending set lives in Redis; a Redis data loss with `search.reindex_interval_minutes = 0` leaves the index stale until the next change or a manual *Reindex products*. | **Accepted risk, to be documented for operators**: keep the periodic reindex on, or reindex after a Redis loss | T115 (search module page en + pl) |

### TM-9 surfaces (signed off, OQ-H)

  | Surface | Recommendation | Reason | Task |
  | --- | --- | --- | --- |
  | Inventory admin lists — `/api/v1/admin/inventory`, `/levels`, `/low-stock`, `/legacy` (SKU, name, stock), `/availability-notifications` (`inventory/backend/routes.admin.ts:124-615`) | **Narrowed** (FR-083) | They list products by id, SKU and name: the same disclosure as the product list | T052 |
  | Inventory assistant "set stock" tool (`inventory/backend/prompt-tools.ts:86-101`) | **Narrowed** (scoped product lookup; hidden ⇒ not found, no write) | Reads a name and writes for any id; same class as the catalog tools (OQ-E) | T052 |
  | Inventory writes by product id (`/levels` PUT, thresholds, import) | **Accepted** | Stock is not price or assortment; FR-038's reasoning for other modules' product-id inputs | — |
  | Price history by product (`price_lists/backend/routes.price-books.ts:536-550`) | **Refused as absent** for a hidden product | A read keyed by product id, with amounts; FR-038 covers edits, not reads | T053 |
  | Price history change lines (`…/price-history/:changeId/lines`, `:552-567`) | **Narrowed** (hidden products' lines dropped) | Lists products of a change | T053 |
  | Price book rows (`…/rows`, read and write) | **Accepted** for writes (FR-038); reads covered by the grid narrowing (T043, T044) | Owner ruling OQ-3: price-book edits by id are not refused | — |
  | `import_export` products export / import (`import_export/.../adapters/products.adapter.ts`) | **Refused (403)** for a non-unrestricted scope | An export lists the whole catalogue; an import by SKU writes a hidden product and its result is an oracle; narrowing a file format is out of scope | T054 |
  | Audit log and admin notifications naming products | **Accepted**, documented; overview warns when a mapped role holds `audit_log:read` | Narrowing audit history needs its own spec; audit is an investigation surface | — |
  | Product feeds, CMS / blog / CRM / tasks product inputs | **Accepted** (FR-038, spec Out of Scope) | Already decided | — |
  | *(2026-12-09, spec D27)* Product feed create, token rotate and file download | **Refused (403)** for a restricted user, `details.reason = product_visibility_restricted` (FR-087; threat model TM-22) | Maintainer ruling on PR #2388; planned in § *Review round 1 — PR #2388* | T139 – T144 |
  | *(2026-12-11, spec D27, owner's answers to OP-27a – OP-27e)* Product feed duplicate (`POST …/product-feeds/:id/duplicate`) and delivery target update (`PUT …/product-feeds/:id/delivery`) | **Refused (403)** for a restricted user, codes `…_product_feed_duplicate` and `…_product_feed_delivery_update` (FR-087; TM-22); `POST …/:id/delivery/test`, edit and generate stay allowed | Owner, 2026-12-11; planned in § *Review round 1 — PR #2388* | T139 – T144 |
| Admin quick order import (`POST /api/v1/admin/quick-order/import`, `quick_order/backend/routes.admin.ts:81`) | **Narrowed** (owner item 6 A, D19; FR-104): a hidden SKU is rejected as `product_not_found`, like an unknown SKU | It resolves SKUs with the `'unrestricted'` audience and no channel (`catalog-lookup.ts:61`, `:88`, `:102`) and returns `productId`, `variantId` and the resolved variant SKU: the same disclosure as the product list | T136 |
| Admin quick order build (`POST /api/v1/admin/quick-order/build`, `routes.admin.ts:97`) | **Refused** per line (owner item 6 A, D19; FR-104), as admin reorder and operator quote create | It writes the lines into the customer's basket or creates a quote request for the customer with no line check (`quick-order-build-service.ts:182`, `:236`) | T135 |

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| Kernel change: membership governor inside `SalesChannelMembershipService` (platform package) | FR-054/FR-059 require that **no** writer other than the rule changes a governed channel, including connectors outside this repository that call `salesChannelMembershipPort`; the accessor is the only place every writer passes (Principle XII) | Refusing per caller in `catalog` misses connectors and `sales_channels`' generic routes; a periodic "repair" lets a product appear before admission (FR-059) |
| Products may end with zero channels when a governor removes or skips (exception to feature 005 FR-008's at-least-one-channel floor, products only, governed channels only) | FR-059 says a new product is on no governed channel until admitted; a rule must be able to remove a product from its only channel | Falling back to the default channel re-adds it to the (possibly governed) default — the exposure FR-059 forbids |
| Admin filtering lags price/designation changes (accepted by the owner, OQ-A A) | List-scale filtering needs precomputed facts | Live evaluation is seconds per page |
| `@endora-commerce/mod-search` gains peer dependencies `bullmq ^5`, `ioredis ^5` (R-22) — no new package in the lockfile | The index queue follows Principle X's BullMQ worker pattern; the module had no queue | An in-process timer (the reindex sweep's shape) is per process and has no wake, dedupe or cross-process single drainer; a hand-rolled Redis poller would rebuild what BullMQ and `ctx.worker`'s gates already give |
| Storefront search becomes eventually consistent for **every** per-product change, not only rule-driven ones (R-22 item 1; owner answer Q-S2, 2026-11-30: accepted) | One writer per index is what makes last-write-wins hold; an inline path beside the queue can land a stale document that nothing re-marks | Queueing only `sales_channels.membership_changed` (R-22 rejected f) |

## Review round 1 — PR #2388 (2026-12-11): D27 product feed refusals — design

**Input**: spec.md D27 (*Session 2026-12-09*, open points closed by the owner 2026-12-11), FR-087,
FR-088, FR-101, US5-19 – US5-28; threat-model.md TM-22. **Measured at** `c53e380215` (this branch) and re-measured at `6eb79f923d` (2026-12-11, after
`origin/master` `d7c13c65f3` was merged as `e328e045ae`); the line numbers below are the re-measured ones. Tasks: tasks.md § *Review round 1 — PR #2388 (2026-12-11)*,
T139 – T149.

### Where each refusal lives

| Action | Route (`product_feeds/src/backend/…`) | Code |
| --- | --- | --- |
| Create | `POST /api/v1/admin/product-feeds` (`routes.admin.ts:227`) | `product_visibility_restricted_product_feed_create` |
| Duplicate | `POST /api/v1/admin/product-feeds/:id/duplicate` (`routes.admin.ts:270`) | `product_visibility_restricted_product_feed_duplicate` |
| Token rotate | `POST /api/v1/admin/product-feeds/:id/token/rotate` (`routes.admin.ts:304`) | `product_visibility_restricted_product_feed_token_rotate` |
| Download, run file | `GET /api/v1/admin/product-feeds/:id/runs/:runId/artefact` (`routes.admin.ts:419`) | `product_visibility_restricted_product_feed_download` |
| Download, published file | `GET /api/v1/admin/product-feeds/:id/artefact` (`routes.admin.ts:436`) | `product_visibility_restricted_product_feed_download` |
| Delivery target update | `PUT /api/v1/admin/product-feeds/:id/delivery` (`routes.delivery.ts:65`) | `product_visibility_restricted_product_feed_delivery_update` |

Every other route of the module is unchanged, named so the builder does not widen the guard: list,
detail, edit (`PATCH`), delete, generate, token revoke, runs, run detail, run issues and their CSV
export, the selection preview and match count, templates (including the **template** duplicate,
`POST /api/v1/admin/feed-templates/:id/duplicate`, `routes.templates.ts:224`), taxonomies, the public route, and of delivery the read, the removal
(`DELETE`), the attempts list and the connection test (`POST …/:id/delivery/test`, owner OP-27b).

*Superseded in part 2026-12-11 (spec D28 – D30; § Review round 1, addendum 2): none of these routes
gains the refusal, but list, detail, `PATCH`, token revoke and the create / duplicate answers now
mask the link for a restricted user, and the two previews, the run issues and their export are
narrowed (T150 – T153). "Unchanged" above still holds for the refusal guard.*

- **Decision — one route pre-handler, owned by `product_feeds`.** A new
  `product_feeds/src/backend/product-visibility-refusal.ts` exports a factory that, given the
  restriction reader, the acting-administrator resolver and the module logger, answers
  `refuseRestricted(code)`: a Fastify pre-handler placed **second**, after
  `requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION)`, on exactly the six routes above
  (`{ preHandler: [requireAdmin(write), refuseRestricted('<code>')] }`). It raises
  `new HttpError(403, ERROR_CODES.FORBIDDEN, '<English sentence of FR-087>', { reason:
  PRODUCT_VISIBILITY_RESTRICTED_REASON, code })` and writes one `warn` line (administrator id,
  action, reason; no feed id, no category), as T123 / T125.
  - *Rationale*: FR-087 places the refusal after the route's permission check and before the feed
    or run is looked up (P2, owner-confirmed). These handlers parse params and body **inside** the
    handler (`parse(idParamsSchema, …)`, no Fastify schema), and the download handlers read the
    entity manager directly with no service method, so the pre-handler is the one place that
    precedes every lookup on all six routes. It is the shape of the customers precedent
    (`customers/backend/routes.admin.ts:288`, `refuseRestrictedImpersonationStart` before
    `requireCustomerId`). Fastify derives a `HEAD` route from every `GET` (`exposeHeadRoutes`, relied on in
    `platform/src/http/health.test.ts:214`); T140 asserts it is refused too.
  - *Consequence, recorded*: the refusal also precedes the **body** parse, so a restricted user with
    a malformed create, duplicate or delivery body gets the refusal, not `400 VALIDATION_FAILED`.
    The API-key precedent answers the body schema first (its schema is a Fastify route schema;
    `BT/integration/api_keys/product-visibility-refusal-invalid-body.qa.test.ts`). Both orders are
    within FR-087 / FR-100, which fix only "after the permission, before the lookup"; refusing first
    discloses less. The changeset and the module page say so.
  - *Rejected*: (a) a check inside `ProductFeedService.create` / `duplicate` / `rotateToken` and
    `DeliveryConfigService.upsert`: those services carry no actor, `duplicate` / `rotateToken` look
    the feed up first, and the downloads have no service method, so it would need actor threading
    through four services plus a separate route check for the downloads. (b) A check inside each
    handler after the params parse: six copies, easy to place after a lookup by mistake. (c) A
    defence-in-depth second check in the services (as `ImpersonationService.start` asks again):
    the six actions have no caller but these routes (checked repo-wide at `c53e380215`: outside these routes nothing calls `ProductFeedService.create`,
    `duplicate`, `rotateToken` or `DeliveryConfigService.upsert`; the `productFeeds` handle that
    exposes the service is resolved only inside `product_feeds`), so
    there is no second entry to defend.
- **Decision — restriction read through the shared degrading shell.** `product_feeds/src/backend/index.ts`
  builds `createDegradingAdminProductVisibility({ isPresent: () =>
  effectiveState.isPresent('product_visibility_rules'), port: () =>
  lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort') })` and answers
  `isRestricted` with `isRestrictedAdmin(shell, adminUserId)`, exactly as `api_keys/src/backend/index.ts:101-132`.
  Absent, disabled or switched off ⇒ the `system` scope ⇒ nobody refused and the port never
  resolved. A read failure while present is **not** caught (TM-22, TM-3 (4)): the request answers
  5xx, never the file. Read per request, never cached (FR-060).
- **Decision — `degrades-without` edge in the manifest.** `product_feeds/src/manifest.ts` gains its
  first `nonBindingDependencies` entry: `{ moduleId: 'product_visibility_rules', name:
  'adminProductVisibilityPort', kind: 'degrades-without', whenAbsent, reason }`, worded as
  `api_keys/src/manifest.ts:109-129`. Not a binding dependency: `product_visibility_rules` is
  deactivatable and off by default, and `product_feeds` must not become undeactivatable with it.
- **Decision — the acting administrator.** `ProductFeedsCradle` gains `adminContextResolver` (the
  composition's resolver, `platform/src/composition/compose-app.ts:1384`; `product_feeds` already
  depends on `auth`). After `requireAdmin` the actor is always an administrator
  (`auth/src/backend/require-admin.ts:66` admits only `kind: 'admin'`; an API key cannot reach these
  routes), so the resolver's `401` branch is unreachable here and the off state is unchanged.
- **Decision — required module options (composer-facing, breaking).** `ProductFeedsModuleOptions`
  (`plugin.ts:331`) gains three **required** options, as `IntegrationsModuleOptions` did for FR-098:
  `feedActorRestriction: ProductFeedActorRestriction` (`{ isRestricted(adminUserId): Promise<boolean> }`),
  `resolveAdminUserId: (request: FastifyRequest) => string` and `log: Pick<PlatformLogger, 'warn'>`.
  A composition without them fails to compile rather than serve feed files nobody checked. The
  routes' deps (`ProductFeedsAdminRoutesDeps`, `ProductFeedsDeliveryRoutesDeps`) take the built
  `refuseRestricted` factory, built once in `plugin.ts` and passed to both. The upgrade note lists
  this under *Breaking* (FR-101: "any the build adds").
  - *Rejected*: optional options defaulting to "nobody restricted" — a composition that forgets
    them silently serves the whole catalogue to a restricted user while the module is on (TM-22).
- **i18n**: five tokens on `_i18n`'s `FORBIDDEN` code (`_i18n/src/manifest.ts:230-240`), sentences in
  `_i18n/i18n/{en,pl}.json` beside the two of FR-100 (`:925-926`), FR-087's texts verbatim. Same
  owner as the precedent: `FORBIDDEN` is `_i18n`'s generic code and the token is its detail
  (R-25 decision 5). The keys and sentences remain product-owner choices to be confirmed by the
  maintainer (spec D27); a change there is a bundle edit only.
- **Admin UI**: none (owner OP-27e: no disabled control, no overview warning). Known effect, accepted
  under OP-27e: the screens download a file through a plain link (`product_feeds/src/admin/api.ts:382-388`,
  `components/FeedLinkCard.tsx:145`, `pages/ProductFeedsListPage.tsx:267`), so a restricted user who clicks it sees the
  `403` envelope as the browser renders JSON, not a toast. Create, duplicate, rotate and the delivery
  save go through the module's API client; how each screen shows a `403` is its existing error
  handling, not changed here and not verified for these codes.
- **Webhooks**: unchanged and not touched by this round (maintainer, D27); only the docs say so.
- **OpenAPI**: the baseline records only `responses.200.description` for these routes
  (`backend/test/fixtures/openapi-baseline.json`), so it is expected **unchanged**; the baseline
  contract test is run as a pin, and regenerated only if it fails.

### Constitution check (review round 1)

*Re-checked 2026-12-11 against `.specify/memory/constitution.md`, in the format of § Constitution
Check above: passes, no new deviation.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | The refusal is `product_feeds`' own pre-handler; `product_visibility_rules` is reached only through its published `adminProductVisibilityPort`, lazily, behind a declared `degrades-without` edge (`specs/conventions/module-composition.md`; `check:port-dependencies`). No new port published, no new module. |
| II API-first | Pass | No contract change: `PRODUCT_VISIBILITY_RESTRICTED_REASON`, `isRestrictedAdmin` and `createDegradingAdminProductVisibility` already exist in `packages/contracts/src/product-visibility.ts`; the wire shape is FR-100's. |
| III TDD (NN) | Pass | T139 – T141 fail first (unit, contract, database); T142 – T144 make them pass. |
| IV YAGNI / deps | Pass | No dependency; no Admin UI change (OP-27e); no new permission. |
| V / VI / VIII | Pass | Tokens `product_visibility_restricted_product_feed_*` in D11's underscore spelling; English code and comments. |
| IX UI reuse | n/a | No screen changes. |
| X Queue consumers | Pass | Workers untouched: scheduled runs and deliveries go on (OP-27d). |
| XI Tenant isolation (NN) | Pass | The scope is read per request in the request's tenant context, as T123 / T125. |
| XII Channel scoping (NN) | n/a | No channel read added. |
| XIII Command-bus auditing (NN) | Pass | The refusal precedes every Command and writes nothing (no feed, token, delivery config or audit entry), as the routes' other refusals and T123 / T125. No new Command, so `BT/integration/product_feeds/command-coverage.test.ts` is unchanged and run as a pin. |
| XV Untouched core | Pass | No overlay surface changes; a composition that builds `productFeedsModule` itself gets a compile error, listed as **Breaking** in the upgrade note (FR-101). |
| XVI Command palette | n/a | No action added. |
| XVII Toggleable modules (NN) | Pass | `product_visibility_rules` absent, disabled or switched off ⇒ nothing refused and the port never resolved; `withModuleOff(…, 'deactivated' \| 'platform-unavailable')` cases in T141. `product_feeds` off ⇒ its routes are not mounted, as today. No catch around the port (`check:port-catches`). |

- **i18n** (`specs/conventions/module-i18n.md`): five tokens with en and pl sentences; the machine
  token on the wire in `details.code` beside the stable `details.reason`; the envelope replaces the
  server's English literal from the administrator's stored language. `check:error-translations`
  and the `_i18n` `registered-bundles-shape` test hold it.
- **Release intent** (`release-intent.md`, `contract-surface.md`): minor changeset for
  `@endora-commerce/mod-product-feeds` (breaking options in `0.x`), `_i18n`'s changeset extended.
- **Commercial data** (`commercial-data.md`): sentences, logs and docs name no category, customer
  or price.

**Verdict**: no deviation; nothing added to *Complexity Tracking*.

### Sequencing

A (T139 – T144, one builder, one stream) → review checkpoint 3f → B (T145 – T148, one tech writer; T149 is the spec record, done in analyze round 8)
→ product-owner acceptance. B edits `0.115.0.md` and the module pages A's behaviour lands in, and
documents A's option names, so it starts after A is green. Before A starts: the product owner runs
`speckit.analyze` on this addendum and the tasks (clean: analysis.md, round 8), and the builder
re-measures upstream drift. **Merged and re-measured (2026-12-11)**: `origin/master` `d7c13c65f3` is
merged (`e328e045ae`), and every line number in this addendum and in tasks.md T139 – T149 is the
one at `6eb79f923d`. What the merge changed that this design relies on: (1) `routes.admin.ts` gained
one import line (every route line +1; `routes.delivery.ts` and `routes.templates.ts` unchanged);
`plugin.ts` gained `previousTokenEncryptionKeys` (lines after `:403` +2 or +3); `index.ts` builds
`requireAdmin` with `deferRequireAdmin(…)` and passes `previousTokenEncryptionKeys` (the build is still
at `:180`); `manifest.ts` gained imports (`docs` is now at `:268`) and a `cliCommands` export after the
manifest. (2) `buildServer` now refuses at boot an `/api/v1/admin/*` route with no marked admin guard
(`28d99dcae1`): `requireAdmin(…)` is marked and stays **first** in each `preHandler` array, so the six
routes keep their guard and `refuseRestricted` needs no `config.adminGuard`. (3) `PUT …/delivery` now
resolves the destination and answers `422 OUTBOUND_DESTINATION_NOT_ALLOWED` for a loopback or
private host (`ecb5878e16`): that check runs inside the handler, after the refusal, so the refusal
still precedes it; the tests' target must be a public-looking host (T140, T141). (4) Stored feed
tokens are bound to their feed and carry a key id (`2500184f13`, `2e6ccdaeb9`); `token_hash` and
`token_prefix` are unchanged columns, so T141's rotate assertions stand. (5) The 0.115.0 note grew
by 846 lines (`:648` *Product visibility rules ships off*, `:768` its *For module and overlay
authors*); T146 cites the new lines. No hunk touches a refusal, a route's permission or the
OpenAPI baseline entries for these routes.

## Review round 1, addendum 2 (2026-12-11): masked link, narrowed previews and issues, FR-033 per-write check, FR-108 pass fence — design

**Input**: spec.md *Session 2026-12-11 — owner direction after the security review of the D27
build* (D28 – D30, FR-105 – FR-108, US5-29 – US5-38, US4-14, the FR-033 record), threat-model.md
TM-1 and TM-22. **Measured at** `f741aebe85` (this branch). Tasks: tasks.md § *Review round 1 —
PR #2388 (2026-12-11)*, Part C (T150 – T157), checkpoint 3g, Part D (T158 – T160).

**Owner position (2026-12-11)**: the repo owner asked for these to be closed directly and for the
product owner's choices marked "to be confirmed by the owner" to be built as written: D29's variant
rules (a hidden variant named by id answers as an unknown variant; none is picked when none is
named; a product with no visible variant answers as an unknown product), D30's issue rules (rows
naming no product are kept; rows whose product or variant is gone are left out; a hidden variant's
row is left out; filters and the limit apply after narrowing), run counts and `publishedItemCount`
stay global (accepted oracle; **superseded 2026-12-14 by D31**, see addendum 3), no UI copy change for the masked link (accepted residual, OP-27e),
and FR-033 keeps "at the moment of the write": the batched pre-check stays and a per-product check
runs inside each write. Nothing in this addendum waits for an owner answer.

### FR-105 — the masked link (D28)

- **Decision — the token view takes the caller's answer as a required argument.**
  `PF/backend/services/feed-dto.ts` `toFeedDto(row, feeds, link)` (`:42`) and `tokenView` (`:81`)
  gain `link: FeedLinkView` (`'live' | 'masked'`), required, no default, so every call site must say
  which. For `'masked'` with a live token, `tokenView` answers the early-token shape —
  `url: publicUrlFor(feed, prefix + '…')`, `urlIsLive: false` — and **never calls
  `revealTokenFor`** (nothing is decrypted for a restricted caller). A revoked or absent token answers
  `url: null`, `urlIsLive: false` before the masking is consulted, as today; `prefix`, `rotatedAt`,
  `revokedAt` are as stored.
  - *Rationale*: the existing masked branch is the wire shape D28 prescribes; a required argument
    makes a new call site that forgets the caller a compile error (TM-3's "never optional, never
    defaulted").
  - *Rejected*: (a) masking in the route after `toFeedDto` built the live URL — the plaintext would
    be decrypted and held for a restricted caller, and a new route copying the list would leak;
    (b) an optional argument defaulting to `'live'` — fail-open (TM-22).
- **Decision — one per-request answer, from the T142 restriction.** `PF/backend/product-visibility-refusal.ts`
  gains `createProductFeedViewer({ restriction, resolveAdminUserId })` returning
  `linkViewFor(request): Promise<FeedLinkView>` (`'masked'` iff `restriction.isRestricted(adminUserId)`)
  and `narrowerFor(request)` (FR-106 / FR-107 below). It is built once in `plugin.ts` beside
  `createProductFeedRefusal` (`:1082`) and passed to the admin and template routes. Read once per
  request (the list asks once, not per row), never cached between requests (FR-060), **not caught**
  (TM-22, TM-3 (4)): a failure answers 5xx, never the live link.
  - Call sites (`PF/backend/routes.admin.ts` at `f741aebe85`): list `:224`, create `:235`, detail
    `:261`, `PATCH` `:279`, duplicate `:289`, token revoke `:357`. `toFeedDto` has no other caller
    (`grep -rn toFeedDto packages backend`). The answer is read **first in the handler**, before the
    params parse and any write, so a read failure on `PATCH` or revoke writes nothing. Create and
    duplicate are refused for a restricted user (T142) and so always answer `'live'` in practice;
    they still ask, so the rule "every token view asks" has no exception to remember.
  - The `issuedToken` of create / duplicate and the rotate answer carry the plaintext by design;
    only unrestricted users reach them (T142). Unchanged.
- **Contract comment**: `packages/contracts/src/product-feeds.ts:904-919` (`productFeedTokenSchema`)
  — `url` / `urlIsLive` also take the masked form for an administrator whose product visibility is
  restricted while `product_visibility_rules` is on (spec 202 FR-105); the link keeps serving. No
  schema change; an empty changeset for `@endora-commerce/contracts` (`release-intent.md`: a comment
  has no release meaning).
- **Admin UI**: none (OP-27e, owner 2026-12-11). The link card renders `feeds.link.masked`; the copy
  is inaccurate for a restricted user and points at *Replace*, which is refused: accepted residual,
  documented (T158).

### FR-106 — previews narrowed (D29)

- **Decision — narrow through the shell `product_feeds` already composes, not a catalog port
  change.** `catalogProductReadPort` has a visibility scope only on `pageProductsByAdminName`
  (`packages/contracts/src/catalog.ts:2846`; `catalog-product-read.service.ts:343-355`); `findById` /
  `findByIds` take none, and the selection scan is `catalogProductFilterPort.listSellable` /
  `countSellable` (`catalog.ts:4326`), which takes none either. `product_feeds/src/backend/index.ts:165`
  already builds `createDegradingAdminProductVisibility` for T142. So `ProductFeedActorRestriction`
  (`product-visibility-refusal.ts:64`) gains
  `narrowerFor(adminUserId): Promise<ProductFeedVisibilityNarrower | null>` — `null` when the scope
  narrows nothing (`narrowsAdminProducts`), else `{ visible(ids) }` bound to the resolved scope and
  answering `shell.filterVisible(scope, ids)`. `index.ts:218` composes it next to `isRestricted`.
  `createProductFeedRefusal`'s dependency narrows to `Pick<ProductFeedActorRestriction, 'isRestricted'>`
  so T139's fakes compile unchanged.
  - *Rejected*: (a) a `scope` on `CatalogSellableProductQuery` — a published-port change with a
    catalog-side implementation and a contract-surface entry, for one preview; (b)
    `pageProductsByAdminName` — admin-name order and membership subquery, not the feed rule; (c) a
    new port — the owner already publishes the read needed (`filterVisible`).
- **Selection preview** (`routes.admin.ts:168` → `ProductSelectionService`): `countProductIds(scope,
  narrower)` and `sampleProducts(scope, limit, narrower)` take the narrower as a **required**
  argument (`null` = narrows nothing); the private `channelProductIds(salesChannelId, narrower)`
  (`product-selection.service.ts:151`) drops hidden ids from each membership page (≤ 1 000 ids, one
  `filterVisible` statement per page) before the scan, so both the SQL count path (`countSellable`)
  and the walk see only visible products and the sample comes from them. `iterateProductIds(scope)`
  (`:184`), the run's entry (`feed-generation.service.ts:704`), keeps its signature and passes `null`:
  a run is never narrowed (FR-087: runs and files unaffected). Only hidden ⇒ `matchedCount: 0`, empty
  sample (US5-34).
- **Template preview** (`routes.templates.ts:250` → `TemplatePreviewService.preview(request,
  narrower)` → `loadSampleItem`, `template-preview.service.ts:290`):
  1. after `catalogProducts.findById` (`:300`): a product the narrower does not let through is
     answered by the **same** `throw` as a missing one (`404 NOT_FOUND`, `'Product not found.'`),
     before `hydrateItems`, so nothing of it is hydrated;
  2. after `hydrateItems`: items whose `variantId` is non-null and not visible are dropped; then the
     existing choice runs on what is left — a named hidden variant meets the existing
     `'Product variant not found.'` throw, no variant named picks the first visible item, and an
     empty list meets the existing `'Product not found.'` throw. When the product has no visible
     variant and a variant is named, the answer is `'Product not found.'`, which is also what a
     named unknown variant of an unknown product gets: from the caller's side the product does not
     exist (D29, product-owner choice built as written).
  Variant visibility is `filterVisible({ variantIds })` on the variant flags, the same table the
  catalog's FR-005 variant predicate reads (`admin-visibility-scope.ts:130-133`). The channel and
  context errors still come first for every caller, as today, so the order of answers is the same for
  an unknown and a hidden product.
- `ProductFeedsTemplateRoutesDeps` (`routes.templates.ts:55`) gains `viewer`; the preview's
  `Cache-Control: private, no-store` stays.

### FR-107 — run issues narrowed (D30)

- **Decision — one narrowing function for the list and the export, with an existence read.**
  New `PF/backend/services/run-issue-visibility.ts`:
  `keepVisibleIssues(issues, narrower, catalog)`, where `catalog` is
  `Pick<CatalogProductReadPort, 'findByIds' | 'listVariantsByProductIds'>`. Per batch: products that
  exist = `findByIds(productIds, { liveOnly: true })`; variants that exist = those of
  `listVariantsByProductIds(liveProductIds)` whose `parentProductId` is the issue's product; then one
  `narrower.visible({ productIds, variantIds })`. A row is kept when it names neither a product nor a
  variant (feed-level), or when its product exists and is visible and its variant (if named) exists
  under that product and is visible. A row naming a variant but no product is left out (fail-closed:
  its product cannot be shown visible).
  - *Why the existence read*: `filterVisible` answers from the flags tables
    (`admin-visibility-scope.ts:168-192`), and nothing shows their rows leaving with a soft-deleted
    product (`listPricingRefs`, which a whole flags build can read, includes soft-deleted products,
    `catalog.ts:2736-2742`). FR-107 leaves out a gone product's row, so existence is read from the
    owner, never inferred from the flags.
  - *Rejected*: the port's SQL predicate inside one `feed_run_issues` query (one statement, exact
    limit) — it cannot see deletion without reading `catalog`'s `products` table (Principle I).
- **List** (`routes.admin.ts:412`): narrower `null` ⇒ today's single query, byte for byte (SC-003).
  Otherwise walk the run's issues with the same filters and order (`reason, createdAt, id`) in pages
  of 500 (offset), narrow each page, stop when `limit` rows are kept or the rows run out. The
  response's `pagination` stays `{ cursor: null, hasMore: false, limit }`; it counts nothing, so
  "what the response counts matches what it holds" holds trivially. Bound: the walk reads at most the
  run's recorded issues, capped by `product_feeds.run_issue_cap` (default 1 000,
  `feed-generation.service.ts:340`).
- **Export** (`:432`): `streamIssueCsv(em, runId, narrow)` (`:563`) gains a required third argument
  (`null` = today) and narrows each keyset page before yielding its rows. The narrower is resolved
  **before** the response headers are set, so a read failure answers a 5xx envelope, not a
  half-written CSV.
- `ProductFeedsAdminRoutesDeps` (`routes.admin.ts:70`) gains `viewer` and `catalogProducts`
  (`plugin.ts` already holds `options.catalogProducts`, `:369`). With a narrower of `null` no catalog
  read is made.
- Run reads (`GET …/runs`, `…/runs/:runId`) and `publishedItemCount` are unchanged for every user
  (D30, owner: accepted oracle, US5-38). *Superseded 2026-12-14 by D31: their counts are withheld
  from a restricted user (addendum 3, FR-109).*

### FR-033 — a per-product check inside each bulk write

The batched read stays (`catalog-bulk-update.service.ts:300` `preCheckChunk`, `PRE_CHECK_CHUNK = 25`
at `:127`): it skips hidden products without opening a transaction. What FR-033 and TM-1 add is a
check **at** the write. The existing in-transaction hooks are the governed-reactivation ones; they
are reused as the shape, not the check:

| Write (bulk path) | Transaction | Existing hook | The visibility check |
| --- | --- | --- | --- |
| Item Command `product.bulk_update.item` (status, visibility, returnable, attribute set, categories, attribute values) — `updateProductForBulkEdit` (`catalog-admin.service.ts:765`) → `#applyProductUpdate` (`:849`) | the Command's | `ProductUpdateGate.beforeReactivation` (`:322`), asked only when switching on (`:969`) | new `ProductUpdateGate.beforeWrite(em)`, asked right after the product row is read (`:867-870`), before anything changes |
| Archive `product.archive` — `archiveProduct` (`:1725`) → `#archiveCommand` (`:1790`) | the Command's, after the row lock (`:1807`) | none | `archiveProduct(id, caller?, gate?)` takes `Pick<ProductUpdateGate, 'beforeWrite'>`; asked right after the locked read, **before** the no-op check (a hidden, already archived product answers not found, not a no-op) |
| Restore `product.bulk_update.restore` — `restoreProductForBulkEdit` (`:1747`) | the Command's, after the row lock | `beforeReactivation` | the same `beforeWrite`, same place |
| Channel status — the scope Command, `writeStatusForBulkEdit` (`product-scopes.service.ts:893`) | the Command's, after the row lock | `beforeWrite` (`:950`), always asked | the bulk's `beforeWrite` (`catalog-bulk-update.service.ts:588`) runs the visibility check first, then the governed check |
| Sales-channel membership — `applySalesChannels` (`:777`), through `salesChannelMembershipPort`, one statement per pair | none of catalog's | none | checked on a fresh read immediately before the first pair write (FR-033's "inside its transaction where the write has one") |

- **The check**: `CatalogAdminService.isProductHidden(scope, productId, em?)` (`:2151`) takes the
  write's `em`, so the existing free `isProductHidden(em, visibility, scope, productId)`
  (`admin-product-visibility.ts:110`) runs the port's predicate on the Command's transaction. Hidden ⇒
  `throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.')`; the Command rolls
  back (no write, no audit entry, no event) and `classifyPerProductError` already answers it as
  `skipped`, `product_not_found` — exactly the pre-check's answer, so a product hidden between the
  two reads is reported as every other hidden product.
- **Cost**: for a scope that narrows nothing `requireVisibility` returns `null` and no statement is
  issued (SC-003; unrestricted, system and module-off runs unchanged). For a restricted scope it is
  one indexed statement per product write (`products.id = any(?)` with the flags subquery), inside a
  transaction that already issues several. **No bench covers the bulk edit**
  (`backend/test/perf/` has none; `product_visibility_rules/admin-list-visibility.bench.ts` measures
  the list); the bound is held by a statement-count assertion in T154 (exactly one visibility
  statement per product write beyond the chunk's one, zero for an unrestricted scope) rather than a
  new bench (Principle IV).
- **Scope**: the scope (the role's mapping) stays the one read per request inline and per execution
  in the worker (`bulk-operation.service.ts:490`, TM-3 (2)); what is per write is the product's
  visibility under it. Recorded, not changed.
- *Rejected*: (a) dropping `preCheckChunk` for the per-write check alone — every hidden product would
  then open a transaction; (b) enlisting the membership pair writes in one catalog transaction
  (`options.em`) — changes their per-pair commit and cache-drop semantics, outside FR-033; (c)
  relaxing FR-033 to "one chunk before" — an owner MUST and a block finding (spec, FR-033 record).
- **Residuals** (recorded, not changed): the sales-channel membership check reads the product's
  visibility on a fresh read immediately before the first pair write, outside any catalog
  transaction, so a visibility change committed between that read and the pair writes is not seen
  (the known membership residual). The bulk item Command's `beforeWrite` runs on an unlocked read
  (the product row read without `for update`, before anything changes), so it has the same
  non-atomic window as the membership residual: a visibility change that commits between that read
  and the Command's write is not seen by it.

### FR-108 — passes never overlap, and an older pass never writes after a newer one

The build (`0226c41509`) holds `pg_try_advisory_xact_lock` on a transaction of its own
(`PVR/backend/workers/website-rule-worker.ts:104`) while the pass writes on other connections in
batches (`website-rule.service.ts:832` `#inTransaction`). Two ways the lock lapses mid-pass: the
server ends the idle holder (`idle_in_transaction_session_timeout`; on PostgreSQL 17+ also
`transaction_timeout`; a pooler's own idle-transaction timeout), or the holder's connection is lost
(terminated backend, network). The interleaving every candidate was tested against: *the holder dies
right after pass A's last check; pass B takes the lock and computes its diff; A's batch commits.*

- **Decision 1 — the holder sets its own timeouts to zero.** First statement of the holder
  transaction: `select set_config(name, '0', true) from pg_settings where name in
  ('idle_in_transaction_session_timeout', 'transaction_timeout')` (the `pg_settings` filter makes it
  valid on PostgreSQL 16, which CI and `docker-compose.yml` run, where `transaction_timeout` does not
  exist), and `set_config('application_name', 'product_visibility_rules:website-rule-pass', true)` so
  operators can tell it in `pg_stat_activity`. Transaction-local: nothing leaks to the pooled
  connection.
- **Decision 2 — a fencing epoch read inside every write batch.** A one-row table
  `website_rule_pass_epochs` (`id smallint primary key check (id = 1)`, `epoch bigint not null`;
  seeded `(1, 0)` by the migration; entity beside `website-rule-stale-product.entity.ts`).
  - `exclusive(work)`: after the try-lock succeeds, one autocommit statement **on another
    connection** — `update "website_rule_pass_epochs" set "epoch" = "epoch" + 1 where "id" = 1
    returning "epoch"` — then `work(fence)` with that epoch. A missing row fails the pass (closed).
    The holder never touches the row: holding its lock for the pass would block every batch.
  - every membership batch of a pass (`#reconcile` `:752` and `applyPreview` `:417`, both through
    `#inTransaction`) runs `select "epoch" from "website_rule_pass_epochs" where "id" = 1 for share`
    as its **first** statement; a different epoch throws `WebsiteRulePassFencedError` and the batch
    rolls back (nothing written; `applyPreview`'s processed rows are deleted only with a committed
    batch; `evaluateMarked` deletes its marks only after `#reconcile` returned).
  - Why it closes the interleaving: B's `update` needs a lock that conflicts with A's `FOR SHARE`
    (`FOR SHARE`, not `FOR KEY SHARE`, which would not conflict), so it waits until A's in-flight
    batch has committed; B reads the catalogue and memberships only after its bump, so its diff sees
    A's batch; every later batch of A reads B's epoch and stops. An older result can land only before
    the newer pass's reads, never after its writes.
  - The worker (`runWebsiteRuleJob`, `:218`) maps `WebsiteRulePassFencedError` like a busy lock: an
    `evaluate` is `skipped` (its marks stay for the next poll), an `apply` or `reconcile` is
    `deferred` (`DelayedError`, no attempt spent), each with a `warn` line naming the job, the pass's
    epoch and the epoch found. FR-108's "a pass that cannot run MUST NOT lose its work" holds.
  - The pass's other statements (`sweepDeletedChannels`, the preview sweep, the marks delete) write
    no membership and are idempotent; they are not fenced.
- **Decision 3 — the fence is explicit.** `WebsiteRuleService.applyPreview(previewId, fence)`,
  `evaluateMarked(fence)`, `reconcileAll(fence)` take `fence: WebsiteRulePassFence`
  (`{ assertCurrent(tx): Promise<void> }`) as a required argument; `WebsiteRulePassLock.exclusive`
  hands it to `work`. Tests drive the composed service through
  `BT/integration/product_visibility_rules/website-rule-fixtures.ts` `websiteRules(h)`, whose adapter
  passes a test-only fence; no unfenced entry exists in production code.
- *Rejected*: (a) **a liveness ping of the holder between phases** — fails the interleaving: the
  holder can die after the ping and before A's batch commits, B computes from state without that
  batch, and A's write then stands against B's newer evaluation (a leave B saw no reason to make).
  It narrows the window, it does not close it, so it does not meet "MUST NOT overwrite". (b)
  **holding the lock on the connection that writes** — a transaction-scoped lock on the writing
  connection means one transaction per pass, which the build rejected (tens of thousands of rows,
  R-11's batched apply); a session-level lock on a pinned connection would need every batch, and
  `salesChannelMembershipPort`'s writes inside them, on that one connection — not expressible through
  the pooled `EntityManager` without threading a pinned connection through the kernel port. (c)
  checking `pg_locks` for the holder's pid inside each batch — not ordered against B's reads (no
  conflict to wait on) and fooled by pid reuse. (d) a Redis lease — not transactional with the write.
- **Migration**: one, `product_visibility_rules`' own (`specs/conventions/module-migrations.md`),
  scaffolded with `pnpm --filter backend run migration:new`; registries regenerated and committed in
  the same commit (AGENTS.md, generated-artefact trap). Not tenant-scoped (a platform-wide pass, like
  `website_rule_stale_products`). Rollback: the table is read only by the pass; dropping it fails
  passes closed.
- **Operator note** (for T158 / T159): passes run one at a time under a Postgres advisory lock held
  by a transaction that stays *idle in transaction* for the length of a pass, named
  `product_visibility_rules:website-rule-pass` in `pg_stat_activity`. It switches off
  `idle_in_transaction_session_timeout` (and `transaction_timeout` on PostgreSQL 17+) for itself, so
  no server setting needs changing. A pooler or proxy that ends idle transactions on its own (for
  example PgBouncer's `idle_transaction_timeout`) and monitoring that kills long idle-in-transaction
  sessions should exempt it or allow the longest pass: if the holder is ended, correctness holds (the
  cut pass stops before its next write and is retried, logged at `warn`), but the pass's work is
  repeated. Use a pooler in session or transaction mode, not statement mode (the holder is a
  multi-statement transaction).

### Constitution check (addendum 2)

*Checked 2026-12-11 against `.specify/memory/constitution.md`.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | `product_feeds` uses `product_visibility_rules` only through the published `adminProductVisibilityPort` behind its existing `degrades-without` edge, and `catalog` only through `catalogProductReadPort`; `catalog` changes stay in `catalog`; the fence table is `product_visibility_rules`' own. No new port, no new module. |
| II API-first | Pass | No schema change; one contract comment (`productFeedTokenSchema`). |
| III TDD (NN) | Pass | T150 – T152, T154 and T156 name the cases that fail today; T153, T155, T157 make them pass. |
| IV YAGNI / deps | Pass | No dependency. One table, justified by FR-108 (Decision 2's rejected list). No bench added (statement-count assertion instead). |
| V / VI / VIII | Pass | English identifiers; `website_rule_pass_epochs` in the module's table prefix. |
| IX UI reuse | n/a | No screen change (OP-27e). |
| X Queue consumers | Pass | The website-rule worker keeps its BullMQ shape; a fenced pass is deferred or skipped like a busy one. Feed runs untouched. |
| XI Tenant isolation (NN) | Pass | Per-request reads in the request's tenant context; the fence row is platform-wide, as the pass is. |
| XII Channel scoping (NN) | Pass | The selection preview still reads members only through `listEntityIdsForChannel`; narrowing filters that list. |
| XIII Command-bus auditing (NN) | Pass | The per-write check runs inside the existing Commands and refuses before any change, so a refused product has no audit entry; no new Command. The fence bump is not an admin or domain write (no audit, as the lock). |
| XV Untouched core | Pass | `ProductFeedActorRestriction` gains `narrowerFor`: a composition that builds `productFeedsModule` itself must add it — the same unreleased **Breaking** bullet as T142's options, updated (T153, T159). |
| XVI Command palette | n/a | No action. |
| XVII Toggleable modules (NN) | Pass | `product_visibility_rules` absent or off ⇒ `scopeFor` answers `system` ⇒ live links, unnarrowed previews and issues, no per-write statement; the port never resolved. No catch around the port (`check:port-catches`). The fence lives and runs only in `product_visibility_rules`' worker, which stops with the module. |

- **i18n**: no new string (the masked copy exists; the not-found messages are the existing ones).
- **Release intent**: `@endora-commerce/mod-product-feeds` (minor, in the same changeset as T144),
  `@endora-commerce/mod-catalog` (patch), `@endora-commerce/mod-product-visibility-rules` (patch,
  migration), `@endora-commerce/contracts` (empty).
- **Commercial data**: logs name ids, epochs and job names, no category, price or customer.

**Verdict**: no deviation; nothing added to *Complexity Tracking*.

### Sequencing (addendum 2)

Part C is three disjoint streams that may run as parallel builders, each in its own checkout:
**C1** `product_feeds` + the contracts comment (T150 – T153), **C2** `catalog` (T154, T155), **C3**
`product_visibility_rules` (T156, T157). No file is shared between streams; each writes its own
changeset file. → review checkpoint 3g → Part D (T158 – T159, the tech writer, in the same pass as
T145 / T146, which edit the same pages; T160, the product owner's spec record) → product-owner
acceptance. Before Part C starts: the product owner runs `speckit.analyze` on this addendum and Part C
/ D; Part A (T139 – T144) is already built, so Part C builds on it. Upstream drift: run
`git log --oneline f741aebe85..origin/master -- packages/modules/{product_feeds,catalog,product_visibility_rules} packages/contracts/src/product-feeds.ts packages/contracts/src/catalog.ts packages/contracts/src/product-visibility.ts`
and re-read every line number above if it prints anything.

## Review round 1, addendum 3 (2026-12-14): withheld run counts, issue export and walk bounds, byte-identity — design

**Input**: spec.md *Session 2026-12-14* (D31, FR-109, US5-38 – US5-41); the three cloud reviews
(code, security, QA) of the D28 – D30 build on `wip/202-docs`. Tasks: tasks.md § *Review round 1,
addendum 3* (T161 – T170). Measured at `9a8fce572c`.

### FR-109 — withheld counts (D31)

- **Decision — one more view of the acting administrator, beside the link.**
  `ProductFeedViewer` (`PF/backend/product-visibility-refusal.ts`) gains `countsViewFor(request)`
  (`'shown' | 'withheld'`) and `feedViewFor(request)` (`{ link, counts }` from **one** restriction
  read, for the four routes that answer a feed). Both read the restriction per request, first in the
  handler, and do not catch a failure (TM-22).
- **DTO** (`PF/backend/services/feed-dto.ts`): `toFeedDto(row, feeds, link, counts)`,
  `toRunSummary(run, counts)` and `toRunDto(run, artefact, feed, counts)` take the view as a
  **required** argument, so a new call site that forgets to ask does not compile (as `FeedLinkView`).
  `'shown'` builds today's object key for key (SC-003). `'withheld'` sets `emittedCount`,
  `skippedCount`, `warningCount`, `consideredCount`, `issueOverflow`, `publishedItemCount`,
  `artefact.itemCount`, `artefact.byteSize` to `null`, `failureDetail` to `null` when the failure
  code is `skip_threshold_exceeded` (its text states two counts), and appends
  `countsWithheld: true` to the feed, the summary and the run.
- **Contract** (`packages/contracts/src/product-feeds.ts`): the count fields become `.nullable()`
  and `countsWithheld: z.literal(true).optional()` is added to `productFeedRunSummarySchema`
  (inherited by `feedRunSchema`) and `productFeedSchema`. *Why `null` plus a marker*: the repo has
  no shared "withheld" value; `price-books`' `withheldMemberCount` (present only for the caller it
  concerns) is the nearest convention, and `publishedItemCount` is already `null` for "no file",
  so the Admin UI needs the marker to tell "withheld" from "none". *Rejected*: omitting the fields
  (breaks every consumer that indexes them, and is still a shape change); a sentinel `-1` (reads as
  a number). It is a contract change (nullable output): minor changeset and the 0.116.0 note's
  *For module and overlay authors*.
- **Admin UI** (`PF/admin`): `api.ts` types follow; a shared `CountCell` renders a withheld count as
  "—" with an `sr-only` explanation and a `title` (keys `runs.counts.withheld`,
  `runs.counts.withheldHint`, en + pl); the run detail's count tiles, the feed's runs table, the feed
  list's published-items column and the overflow banner (not shown when `issueOverflow` is `null`).
- **Not withheld** (open for the owner, spec D31): `status`, `publishedAt`, `publishedArtefactId`,
  `artefact` present or `null`, delivery attempts.

### Issue CSV export — a mid-stream failure fails visibly (QA W1, code NIT 1)

`streamIssueCsv` narrows each page after the `200` and the headers were sent. A rejected read on page
two or later ended the `Readable.from` stream with an error that Fastify logs, but the client could
not tell the file was cut. **Decision**: the route wraps the generator so a failure is logged
(`request.log.error` with the run id and the error) and the response's raw socket is destroyed
(`reply.raw.destroy(err)`), so the client sees an aborted transfer (no terminating chunk), never a
clean end. The comment that claimed "never a half-written CSV" is corrected: a failure **before** the
headers is a `5xx` envelope; one after them aborts the transfer.

### Narrowed issue walk — a hard bound (QA, re-derived)

`collectVisibleIssues` is bounded only by `product_feeds.run_issue_cap`, a setting with no maximum
(manifest declares a default of 1 000 and no bound). For a restricted user whose rows are mostly
hidden, one list request can read every recorded row. **Decision**: `RUN_ISSUE_WALK_MAX_ROWS =
20 000` (40 pages of 500, 20× the default cap) bounds the rows read; past it the walk answers what it
kept (fail-closed: rows not reached are left out, which narrowing already allows). Tests pin the page
boundaries (exactly 500, 501, an all-hidden page, the limit applied after narrowing) for the list
walk and the CSV export.

### Byte-identity for unrestricted users (QA W2)

- (a) The issue CSV's `csvCell` came from upstream (`c68fde06fd`, merged by `10c05fc218`), not from
  this feature: it is today's behaviour for every caller. The changeset and notes say nothing of it.
- (b) The template preview's lower-cased variant compare is this feature's (`7c71ecca1b`) and is
  needed only on the narrowed path (the narrower answers the database's spelling). It is restored to
  the exact compare when the narrower is `null`, so an unrestricted preview is today's (SC-003). For a
  restricted user an upper-case visible variant renders and an upper-case hidden one answers as
  unknown: no oracle either way. The changeset sentence claiming upper-case acceptance for everyone
  is removed.

### FR-108 fence — test gaps (QA, re-derived)

A pass whose epoch a newer pass bumped is pinned against the database for evaluate and apply only
through a lost holder, and not for reconcile; the worker's deferral log is pinned on stand-ins only.
**Added**: a real-DB case per job (`apply`, `evaluate`, `reconcile`) through `runWebsiteRuleJob` whose
epoch is bumped after the lock was taken: no membership event, the snapshot and the marks intact,
the outcome `deferred` / `skipped`, and one `warn` naming the job and both epochs. Housekeeping that
writes no membership (the deleted-channel sweep, the expired-preview delete, the window schedule) is
outside FR-108 and not fenced.

### Release intent (code review NIT)

`.changeset/202-website-rule-pass-fence.md` adds a migration and table and a **required** `fence`
parameter to `WebsiteRuleService` methods: a break of an exported signature in `0.x` is `minor`
(`specs/conventions/release-intent.md`), not `patch`.


## Review round 1, addendum 4 (2026-12-14): generate and selection edits refused — design

**Input**: spec.md *Session 2026-12-14 (continued)* (D32, FR-110, US5-40, US5-42 – US5-47; OP-27c,
FR-087, FR-088, FR-101 amended); the residual the D31 builder recorded (a run's status still answers
for a selection the restricted user wrote). Tasks: tasks.md § *Review round 1, addendum 4*
(T171 – T178). Measured at `2811bd28a`.

### FR-110 — generate (D32)

- **Decision — the D27 pre-handler with a sixth code.** `PF/backend/product-visibility-refusal.ts`:
  `PRODUCT_FEED_REFUSAL_CODES` gains `product_visibility_restricted_product_feed_generate` (sentence,
  action `product_feed.generate`); `routes.admin.ts` `POST …/:id/generate` takes
  `[requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION), refuseRestricted('…_generate')]`. It reads nothing
  but the acting administrator, so it precedes the params, `startManualRun` (the disabled and
  unbound-template `409`s) and the enqueue: the answer does not depend on the feed (P2).
- Scheduled runs (`feed-schedule-reconciler.ts`, the BullMQ repeatable job) never pass through the
  route and run in the system scope: unchanged.

### FR-110 — a selection-changing edit (D32)

- **Decision — the selection fields** (`updateProductFeedRequestSchema`,
  `packages/contracts/src/product-feeds.ts:1033`, against what `feed-generation.service.ts` reads):

  | Field | Refused when changed | Why (what a run does with it) |
  | --- | --- | --- |
  | `selectionRule` | yes | which products are considered |
  | `salesChannelId` | yes | the channel's products and its prices |
  | `priceListId` | yes | the prices; a product without a price is skipped (`missing_price`) |
  | `currencyCode` | yes | the prices; `missing_price` |
  | `pricePresentation` | yes | gross or net prices; `zero_tax_rate_on_gross_feed` skips |
  | `taxCountry` | yes | the tax rule of a gross price; skips as above |
  | `languageCode` | yes | texts and links through the language chain; `missing_required_field`, `unresolvable_link` skip |
  | `feedTemplateId` | yes | the fields; `missing_required_field`, `missing_image`, `unmapped_provider_category`, `unsupported_product_type`, the sub-cent pack skips |
  | `name`, `slug`, `schedule`, `enabled` | no | none of them changes which products or prices the file holds (the slug names the file and the link's path) |

  The list lives in one exported constant, `PRODUCT_FEED_SELECTION_FIELDS`; a unit test pins it
  against the update schema's keys, so a new key in the schema fails until it is classified.
- **Decision — compare with the stored value, not the key's presence.** The Admin UI's settings form
  (`FeedSettingsForm.tsx:71`) sends `selectionRule`, `pricePresentation` and `taxCountry` on every
  save; refusing on presence would refuse a rename. `changedSelectionFields(body, stored)` (pure,
  exported) normalises as `toPartialWriteValues` (`product-feed.service.ts:477`) does: currency and
  tax country upper-cased, `''` / `null` tax country as `null`, ids lower-cased, `priceListId`
  `null` as `null`; `selectionRule` is parsed with `productSelectionRuleSchema` (both sides) and
  compared as canonical JSON (sorted keys). A value that does not parse is a change. The form is
  changed too, to send a selection field only when the user changed it (fewer comparisons, the same
  result).
- **Decision — a second pre-handler, after `requireAdmin`.** `createProductFeedSelectionRefusal({
  restriction, resolveAdminUserId, log, storedSelection })`: (1) `isRestricted` — unrestricted ⇒
  return, nothing more read (SC-003); (2) the body carries no selection key ⇒ return; (3)
  `storedSelection(id)` — `null` for a malformed id or a missing feed ⇒ return, the handler answers
  `400` / `404` as today; (4) any changed field ⇒ `warn` (administrator, action
  `product_feed.selection_update`, reason; no field names, no feed) and `403` with the code's
  sentence. No read is caught (TM-22). `storedSelection` is `ProductFeedService.findSelection(id)`,
  one `findOne` on `product_feeds` by id.
  - *Why it may read the feed*: the decision depends on the stored value by definition. What it
    discloses (whether the sent value equals the stored one, and whether the feed exists) the
    edit's own `200` answer already returns to any writer; it reads no product, run or category.
  - *Rejected*: (a) refuse on presence — breaks the rename (above); (b) compare inside the handler
    after the parse — a malformed body would answer `400` and a restricted caller would reach
    `ProductFeedService.update`'s binding validation before the refusal; (c) one shared
    `ProductFeedActorRestriction` read with the viewer — the viewer asks first in the handler and
    the refusal must precede it; two reads per request is D27's existing shape on create and
    duplicate.
- **Composition** (`plugin.ts:1084`): built beside `refuseRestricted`, passed to
  `registerProductFeedsAdminRoutes` as `refuseRestrictedSelectionChange`.

### i18n, contract, Admin UI

- `_i18n`: `errors.FORBIDDEN.product_visibility_restricted_product_feed_generate` and
  `…_selection_update` (en, pl; FR-110's sentences); the `FORBIDDEN` token list in
  `packages/modules/_i18n/src/manifest.ts` gains both (the platform error-code block test reads it).
- Contract and OpenAPI: no request or response shape changes (a `403 FORBIDDEN` envelope is already
  the platform's); `contracts/admin-api.md` §4 and `contracts/events-and-errors.md` list the codes.
- Admin UI (`PF/admin`): no control disabled (OP-27e). `ProductFeedDetailPage` and
  `ProductFeedsListPage` show the API error's message on a failed generate (the list today shows
  `feeds.loadFailed`, which hides the refusal); `FeedSettingsForm` shows `envelope.error.message`
  and sends a selection field only when changed.

### Constitution check (addendum 4)

I (the refusal stays inside `product_feeds`, through the restriction port it already composes), II
(no shape change), III (red first: T172 – T175), XI / XII n/a, XIII (a refused edit runs no Command,
so no audit entry), XVII (module off ⇒ `isRestricted` false ⇒ nothing refused). No new dependency.

### Sequencing (addendum 4)

T171 (spec) → T172 – T175 red → T176 code → T177 docs, changesets, re-pin → T178 verification.

## Review round 1, addendum 5 (2026-12-15): the selection check inside the write

**Input**: the maintainer's ruling on PR #2388 of 2026-12-15 (spec.md D32, *Maintainer ruling
2026-12-15*; FR-110): the D32 residual is not accepted. The pre-handler of addendum 4 compares the
body with `findSelection`'s read, taken before the transaction; another administrator's edit that
commits between that read and the write makes a re-sent old value "unchanged" against the read and
"changed" against the row, and the write stored it.

- **Decision — keep the pre-handler, add the authoritative check inside the Command.** The
  pre-handler stays: it answers before the body is parsed and the bindings are validated, which
  addendum 4's rejected (b) relies on. `makeUpdateFeedCommand(feedId, patch, selectionCheck?)` takes
  an optional `{ guard, sent }`. With it, `capture` — the transaction's first statement — and `run`
  load the feed with `{ lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true }` (`SELECT … FOR UPDATE`,
  past the identity map), and `run` calls `guard.refuseChange(sent, storedSelectionOf(feed))` before
  `Object.assign`. A change throws the pre-handler's `HttpError` (same code, `details`, sentence and
  one `warn` line, via the module's one `refusal()` builder) inside `CommandBus.run`'s transaction:
  rolled back, no audit entry, no event. The lock is held to the commit, so no edit can land between
  the check and the flush; a concurrent edit waits, and Postgres's `FOR UPDATE` under read-committed
  returns the row as that edit committed it.
- **Decision — where the restriction comes from.** The `PATCH` handler already asks
  `viewer.feedViewFor(request)` once, first; that one read now also answers `selectionWrite`: a
  `ProductFeedSelectionWriteGuard` bound to the acting administrator and the module log when
  restricted, `null` otherwise. The handler passes it as `feeds.update(id, body, { selectionWrite })`;
  nothing is cached between requests (FR-060), and a failed read rejects before any write (TM-22).
  `sent` is the parsed body; `changedSelectionFields` normalises as the write does, so the parsed and
  the raw body compare alike.
- **SC-003**: without a guard (unrestricted, module absent / disabled / off — `isRestricted` is
  `false` — and every non-route caller, the system scope included) `makeUpdateFeedCommand` is called
  with two arguments and reads exactly as before: no lock, same audit, same event.
- **Rejected**: (a) an optimistic `version` check — a restricted user's stale `version` would be a
  `409` that still discloses nothing, but the update body carries no version and adding one is a
  contract change; (b) re-reading without a lock inside the Command — narrows the window, does not
  close it; (c) locking for every caller — unnecessary for SC-003's byte-identical path.
- **Composition**: `createProductFeedViewer` takes the module log (`plugin.ts`). Constitution: XIII
  (the check is inside the Command, so a refused write audits nothing), III (red first: T180, T181),
  IV (no dependency: `LockMode` is `@mikro-orm/core`'s, already a dependency).
- **Sequencing**: T179 (spec) → T180 – T181 red → T182 code → T183 docs, changeset, verification.
