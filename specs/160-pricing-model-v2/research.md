# Research — Pricing model v2 (feature 160, P1 of D-287)

Phase 0 of `/speckit.plan`. The pricing *semantics* are not researched here: they are D-287
(`specs/pricing/decision-record.md`, ratified 2026-10-21) and the vectors of
`specs/pricing/worked-examples.md` §10, and this file cites them rather than re-deciding them. What is
decided here is **how** P1 builds that model in this repository: what it keeps from P0, how the
migration order and module boundaries constrain the conversion, how the price surface is shaped and
measured, how the API is versioned, and how P1 and P2 ship together.

Every item is *Decision → Rationale → Alternatives rejected*. Verified against `origin/master` at
`c9570491c` (P0 merged), 2026-10-21.

---

## R1. What P1 keeps, re-points and replaces from P0

P0 (`fix/pricing-read-path-hardening`, merged in #394) hardened the read paths of the **current**
model. P1 changes the model behind the same seams.

| P0 artefact | P1 | How |
| --- | --- | --- |
| `PricingGeneration` (`PL/backend/services/pricing-generation.ts`, channel `b2b:price_lists:pricing-generation`, after-commit bump, every process subscribes on boot) | **Keep** | Every P1 write (book, row, channel set, audience member, base book, precedence) bumps through it exactly as P0's audited writes do. P1 adds bumps for the events P0 left open: catalogue product/category/attribute changes and a channel's currency change (R9). The surface refresh worker bumps when it publishes a refreshed profile (R7). |
| Sweeper invalidation (`price-list-status-worker.ts`, `pricingCache` = `PricingGeneration`) | **Keep, demote** | FR-047 makes dates authoritative at read time (`startsAt ≤ now < endsAt` in the applicable-book query), so the sweeper no longer decides what is charged; it still flips `status` for the admin and bumps, so the LRU never serves a book past its end for longer than one sweep. |
| `PricingCache` (in-process LRU, 60 s) | **Keep, re-key** | The key's `organizationId`/`customerGroupId` pair becomes the **pricing profile id** (R6): buyers whose applicable books are identical share entries. P0 measured 5.3 % hit rate at 50 organisations because the key carried the organisation. |
| `resolveListingPrices`, `resolveListingPriceDetails`, `resolveLinePrices` (`pricing-service.interface.ts`) | **Keep as the only sanctioned entry points; replace the body** | Same names, same batching contract (statements independent of the number of products/lines). Their inputs gain `variantId` per line/product where missing; their results gain the price source, compare-at and variant range (contracts/pricing-resolution-v2.md). The bodies call the new three-tier resolver. |
| `resolveEngine`, `resolveLinePrice` (single) | **Keep as thin wrappers over the batch** | They stay on `PricingServiceContract` because overlays decorate them (`specs/conventions/pricing.md`, *An overlay that decorates…*). Their results change shape (R11). |
| `effectiveCustomerGroupId` (`customer-group-rule.ts`) | **Keep verbatim** | It is D-287's "one effective group" (§5.2) already; P1 calls it from profile resolution. |
| `CartLinePricing.orderablePrices` (carts, the one chain since #168) | **Keep, re-point** | Its four steps stay (agreed price at the agreed quantity → price list → own price → unpriced). Step 3 ("the product's own price", `defaultPrice`) **is removed** (FR-018): a line no tier prices is unpriced. It passes `variantId` (already on the line) and stores the returned price source (FR-030). |
| `BuyerLinePriceService` (quote reference prices, admin probe) | **Keep, re-point** | Already on `resolveLinePrices`. The admin probe's explanation grows to FR-020's (tier, cell, book, row, reference, precedence version). |
| Identity tests `listing-prices-batch`, `line-prices-batch`, `unit-price-ordering`, `cart-read-equals-placement`, `customer-own-group-every-path` | **Keep the obligation, rewrite the fixtures** | Each asserts *batch == single* or *sort == card* or *cart read == placement*; the obligation is model-independent. Their fixtures are written against the old model (rules, brackets), so they are rebuilt on the §10 fixture. `unit-price-ordering` becomes *surface == live* (R7). |
| P0's N+1 still open: admin order preview, external order intake probe, product feed generation | **Fix in P1** | FR-028 re-points every consumer to the batch; these three are the ones P0 left, and they are rewritten anyway because their result shapes change. |

**Rationale.** P0 built exactly the seams D-287 §6 asks for (after-commit, cross-replica, batched,
one group rule, one cart chain). Re-implementing any of them would create a second copy of a rule —
the failure `current-model.md` §1.4 records twelve times.

**Rejected.** Replacing the pricing service with a new port name (`priceBookService`): every
consumer and the overlay seam would change for no semantic gain; the published names are what
consumers and overlays already depend on.

## R2. Migration order and the catalogue fields — do not convert them

**Finding (kept).** Migrations execute *module by module in a topological order of the manifest
`dependencies` graph* (`specs/conventions/module-migrations.md` item 3). `price_lists` depends on
`catalog`, so **every pending `catalog` migration runs before every pending `price_lists`
migration** in one `migrate` run, whatever the timestamps. A `price_lists` migration may *read* a
`catalog` table (`check:module-boundary` R1: the dependency is declared) but may not write or alter
one (R2). So a `price_lists` conversion can never read a `catalog` field that a `catalog` migration of
the same release drops.

**Decision (owner ruling, 2026-10-21): one release, no conversion of the catalogue fields.** The
conversion reads only `price_lists`' own data — Default-list brackets become base-book rows of their
currencies (R4). `products.attribute_values.defaultPrice` and `product_variants.price_override` are
**not** converted; `catalog`'s own migration in this release drops `price_override` and strips the
`defaultPrice`/`price` keys, and `catalog`'s code, DTOs, admin field and import stop knowing them
(FR-042, FR-043). With nothing reading the fields across modules, the ordering cannot bite.

**Rationale (the owner's).** A variant price override was never charged (`current-model.md` §1.4),
so converting it would turn a never-paid number into a charged price; the product *default price*
mattered only for products without a Default bracket; there is no production deployment, the demo
seeds base prices directly (FR-044, R13) and development price lists are dropped and reseeded (N13).

**Accepted cost.** In a development database, a hand-made product without a Default bracket has no
price until a demo reset or a manually entered base price. **Caveat**: if a production deployment
appears before this release ships, the ruling is to be revisited.

**Rejected.**
- *Two-release removal* (P1 removes the fields from code, `catalog` drops them physically in the next
  release) — **rejected by the owner, 2026-10-21**: it leaves inert storage behind for a release to
  protect a conversion that should not happen.
- *A cycle* (`catalog` depending on `price_lists`) to invert the order: a cycle is a diagnostic, not
  an ordering tool, and it would make `catalog` — non-deactivatable — depend on a switchable module.
- *`catalog` writes the converted rows into `price_lists`' tables*: R2 forbids a migration owned by
  one module writing another's table.
- *A `catalog`-owned holding table* read by `price_lists` and dropped later: the drop has the same
  ordering problem, and the table is a third temporary home for a price.
- *Converting at boot* (`installHook`): the column would already be gone in the same run.

## R3. Storage — evolve `price_lists`' tables, add three, drop four

**Decision.** As `data-model.md`. In brief: `price_lists` gains `currency_code` (from the legacy
`currency`), `audience_kind`, and uses the legacy `priority`; loses `application_rule`, `code`,
`is_default` and `modified_at`'s tie-break role. `price_list_matrix_entries` keeps its name, gains
`variant_id`, `percent` (signed) and `amount` adjustments, loses `organization_id`/`currency_code`.
New: `sales_channel_price_lists` (a registered channel bridge, below), `price_list_audience_members`,
`price_list_precedence`, plus the surface pair `price_profiles` / `price_profile_prices`. Dropped: `price_list_products`,
`price_list_price_brackets`, `price_list_items`, `price_list_assignments`.

**Rationale.** D-287 §5.1 keeps the matrix table ("table kept, name kept"); every drop is the
module's own table, ordered within the module by timestamp (§R2 does not bite).

**Audience members: two nullable FK columns, not one polymorphic id.** `organization_id` → 
`organizations`, `customer_group_id` → `customer_groups`, a CHECK that exactly one is set, and a
service rule that all members of a book are of the book's kind. Both owners are already in the
manifest `dependencies` (`PL/manifest.ts:81-88`), so `fk-dependency-drift` is unaffected, and
`on delete cascade` gives the spec's edge case (a permanently deleted member leaves the set) for
free. D-287 §5.1 sketched one polymorphic column "checked in the service"; real FKs are strictly
better and change no semantics.

**Channel set: a registered Principle XII bridge, not a private join table.** D-287 §5.1 sketched
`price_list_sales_channels`. Principle XII requires channel memberships to be read and written only
through the kernel's `SalesChannelMembershipService`, over bridges their owning module registers in
`salesChannelBridgeRegistry` (`packages/platform/src/kernel/sales-channels/channel-bridge-registry.ts`).
So the table is `sales_channel_price_lists`, entity type `price-list` is added to
`ChannelMemberEntityTypeSchema`, and `price_lists` calls the membership service — which also gives the
kernel's channel-delete cleanup for free. The hot path asks `listEntityIdsForChannel('price-list',
channelId)` once per (channel, generation) and filters its own tables by those ids. A private table
queried directly was rejected: it is the fail-open, bypassed-accessor pattern XII was written against.

**Rejected.** Renaming `price_list_matrix_entries` to `price_book_rows`: churn in every query,
audit reference and test for a name.

## R4. One-shot conversion and removal (FR-041, FR-042, N13)

**Decision.** Two `price_lists` migrations, each scaffolded with `pnpm --filter backend run
migration:new` and ordered by timestamp within the module: an **expand** migration that creates the
new tables and columns (step 1, landed first so the branch stays green while consumers move), and the
**conversion** migration that runs steps 2–5 inside one transaction, landed in the removal phase once
nothing reads the old tables. Both ship in the same release; on a database migrating across the whole
release they run back to back.

1. create the new tables and columns;
2. create one system base book per currency that has a Default-list bracket or is the platform
   default currency (the default channel's `default_currency`); the platform default currency's book
   keeps the id `00000000-0000-4000-8000-00000000d51b`;
3. copy every Default-list bracket into a product row of its currency's base book;
4. delete every non-system price list (cascades rows, roster, brackets) and the Default list's own
   matrix entries (N13: only Default brackets are converted);
5. drop the old tables and columns of `price_lists`.

The catalogue fields are not read (R2); `catalog`'s own migration in this release removes them.

A dry-run report is **not** built (decision-record §8.1). The step is one-way for data: `down()`
recreates the old tables' shape empty and drops the new ones, so a rollback leaves a reseedable
database rather than a half-converted one.

**Rationale.** No production deployment (§8); the demo is reseeded (R13). Step 3 is the only data a
developer would miss; the catalogue fields are not converted by owner ruling (R2).

**Rejected.** Converting Application rules into books: §8.1 rejects it (N13).

**Amended 2026-10-24 (owner decision) — a list something still refers to is retired, not
deleted.** Client instances run 0.107.0 (§8's "no production deployment" no longer holds), and a
product feed there can be pinned to an old-model list through `product_feeds_price_list_fk`, which
is `on delete restrict`. Step 4's set delete stopped on it, and because the migrator runs with
`allOrNothing`, the whole upgrade rolled back — an instance on 0.108.0 code with a 0.107.0 schema.
A `product_feeds` migration cannot release the key first: migrations run module by module in the
topological order of the manifests' `dependencies` (`migration-order.ts`), and `price_lists` is a
dependency of `product_feeds`, so every pending `price_lists` migration runs before any
`product_feeds` one.

So step 4 deletes each list in its own savepoint and, on SQLSTATE 23503, **retires** it: the list
keeps its id, loses its rows, audience, channel bindings and dates, becomes `expired` and for
everyone, and is renamed "… (removed by the 0.108.0 upgrade)". It is generic — no foreign table is
named or read — so Principle I holds. `product_feeds`' migration
`20261023T234605_product_feeds_price_list_fk_dropped` then drops the key (it runs after the
conversion, which no longer needs it gone), so the operator can delete the retired book; the feed
code already tolerates a dangling pin (`namedListPublishability` answers `not_found`, the next run
withdraws the file, R18). An upgrade needs no manual step. This is the one departure from N13: a
development list nobody refers to is still deleted.

*Rejected:* `price_lists` dropping or relaxing `product_feeds`' key itself (a write to another
module's table, Principle I); a `product_feeds` migration ordered first (impossible, above);
splitting the conversion across both modules and a runtime purge (three moving parts for one
row); a manual pre-upgrade unpin (the owner requires none).

## R5. Resolver — three tiers over a rank table, batched

**Decision.** A pure function `resolvePrices(candidates, buyerProfile, precedence)` over rows already
loaded for the page (one statement for the applicable books, one for their rows filtered by the
page's products/variants/categories/attributes, the catalogue facts through the existing catalogue
ports), implementing decision-record §5.2 verbatim, with the **rank table** built once per
`(precedence version)` from `price_list_precedence` (§5.6). Base, catalogue, buyer and sale tiers
are four passes over the same candidate array, so the batch stays at a constant number of
statements (the P0 budget). Percentages and adjustments use integer arithmetic in ten-thousandths
(the existing `matrix-decimal.ts`).

**Rationale.** It replaces three mechanisms (rule evaluator, `pickPriorityChain`, in-list matrix
ranking) with one comparator whose first component is configurable — the property §5.6's tests rely
on (one populated cell with the smallest rank wins).

**Rejected.** Keeping `pickPriorityChain` for list choice and a matrix ranking inside the list: that
is the two-layer model D-287 removes.

## R6. Pricing profile — the shared key of cache and surface

**Decision.** For a request `(channel, currency, organization chain, effective group)` the
**applicable buyer books** are the active regular and sale books on that channel and currency whose
audience set contains a chain member or the group. The **profile** is the sorted tuple of
`(book id, audience kind, chain depth)` plus `(channel, currency, precedence version)`; its id is a
stable hash. Guests and buyers with no applicable buyer book share the **everyone profile** of the
channel and currency. Profile resolution costs one indexed statement
(`price_list_audience_members (organization_id | customer_group_id)` ⋈ header, filtered by the
channel's book ids from the membership service), cached
per `(organization, group, channel, currency)` under the pricing generation.

**Rationale.** Two buyers with the same profile get the same price for every product by
construction (resolution reads nothing else about the buyer), so the LRU and the surface can key on
it. This is OroCommerce's Combined Price List sharing (`specs/pricing/peer-platforms.md` §2.4).

## R7. Price surface for sort and range (FR-026, FR-027, SC-005)

**Decision.**

- **Tables**: `price_profiles (id, channel_id, currency_code, precedence_version, key_hash,
  book_vector jsonb, built_at, state)` and `price_profile_prices (profile_id, product_id, amount,
  max_amount, compare_at, source_tier)`, PK `(profile_id, product_id)`, covering index
  `(profile_id, amount, product_id)`.
- **Density**: the everyone profile of each (channel, currency) holds every product it prices; a
  buyer profile holds **only** the products whose quantity-1 answer differs from the everyone
  profile's (sparse).
- **Sort/range**: a buyer page is a **two-stream merge** — the buyer profile's rows, then the
  everyone profile's rows excluding products the first stream holds — built with
  `unit-price-ordering.ts`' existing shapes (scalar `limit 1` exclusion, leading-stream watermark,
  keyset on `(amount, product_id)`), which measured 0.69 ms per exclusion probe and 2.88 ms for a
  shadowed stream (`unit-price-ordering.ts:13-41`). The candidate-vector machinery
  (`price-list-candidate-vector.ts`, 2^k category enumeration, matrix streams) is deleted.
- **Maintenance**: a BullMQ queue `price_lists.surface` with a worker attached through `ctx.worker`
  (Principle X; the `crm` value-recalculation worker is the pattern). Jobs are coalesced per
  `(profile)` or `(product set)`: a book/row/membership/channel-set write enqueues the affected
  profiles; a base-price write enqueues the everyone profiles of its currency; catalogue events
  (R9) enqueue the affected products in every profile; a precedence version enqueues a full rebuild
  (P3 uses it). Each refresh writes in one transaction and bumps `PricingGeneration`.
- **Profile miss**: a buyer whose profile has not been built (a new organization, a membership just
  changed) gets the profile built **synchronously for the requested restriction** (the category or
  search id set the catalogue passes, as today's `restrictToProductIds`) and the full build enqueued.
  The answer is still exact; only the first page after a change pays the build.
- **Live paths never read the surface** (FR-027): cart, checkout, PDP, quotes, order intake resolve
  live; cards on a listing page resolve live through `resolveListingPrices`, which is why an identity
  test (surface == live, product by product, per preset) is the guard.

**How SC-005 is reached.** The sort cost no longer depends on the number of books (today one stream
per candidate list, plus a computed relation per matrix list — 41 ms at 2 000 products for one
category percentage, `matrix-resolver.bench.ts:37-45`); it is two index-ordered streams whatever the
buyer. The dominant term is the exclusion probe count, bounded by the watermark.

**How SC-005 is measured.** A new bench `backend/test/perf/price_lists/price-surface.bench.ts`
(`PERF_RUN=true`), fixture: 50 000 products in 200 categories, 2 colour values, 1 000 organizations
in 20 customer groups, 500 organizations with a book (300 product-row books of 200 products, 150
category-percentage books, 50 all-products percentage books), 20 group books, one everyone book on
the channel. Timed p95 over 50 iterations, cache off: first page of 50 ascending and descending,
for a guest, a group-only buyer, and one buyer of each organization-book kind; plus a price-range
page; plus storage (rows, index size) of `price_profile_prices`. Budget **150 ms p95** (SC-005),
asserted. A second scenario times a full surface rebuild and a single-book refresh, to state the
60-second freshness bound of SC-005 against measured numbers. The bench records its results in its
header, as `resolver.bench.ts` does.

**Storage risk and its gate.** An all-products percentage book materialises a row per product for
its profile (50 books × 50 000 = 2.5 M rows in the fixture). If the bench's storage or rebuild time
exceeds what it records as acceptable, the decided mitigation is D-287 §6 point 4's *profile factor*:
a profile whose only difference from its parent is one all-products percentage stores the factor and
no rows, and its stream is the parent's scaled. It is designed now (`data-model.md`, nullable
`price_profiles.uniform_percent`) and implemented only if the bench requires it — a task with a
measured trigger, not a speculative branch.

**Rejected.**
- *Keep the per-list stream merge on the new tables*: still one stream per book and a computed
  relation per percentage book; the 41 ms at 2 000 products is the curve SC-005 exists to break.
- *Meilisearch price fields per profile*: Oro does this; here it would multiply the index by the
  number of profiles, and the search module routes price sorts to Postgres already
  (`CAT/backend/routes.public.ts:256-275`). The everyone-price field stays an optional P3 item.
- *Dense per-profile rows*: 1 000 × 50 000 = 50 M rows for no gain over the sparse rule.

## R8. Variants (FR-012, FR-016, FR-017, FR-024, FR-031)

**Decision.** Rows gain `variant_id` (FK `product_variants`, `on delete cascade`; `product_id` set to
the parent for the page prefetch). Effective attributes are the product's values overlaid by the
variant's `variantAttributeValues`, read through `catalog`'s product read port, which already exposes
variants (`catalog-product-read.service.ts`). A listing resolves every variant of the page's variant
products in the same pass and returns min/max; the surface stores both. Cart and order lines already
carry `variant_id`; the cache key already carries it.

**Rejected.** Variant price modifiers stored in `catalog` (#377's wording): D-287 §5.8 V-e.

## R9. Catalogue facts and their invalidation

**Decision.** `price_lists` subscribes (`ctx.subscribe`) to `product.created.v1`,
`product.updated.v1`, `product.archived.v1`, `product.deleted.v1`, `category.updated.v1` and
`attribute.updated.v1` (the catalogue's published events), and on each: bumps `PricingGeneration`
(closing P0's open item "catalog writes do not invalidate") and enqueues a surface refresh for the
products concerned. Whether a category *assignment* change emits `product.updated.v1` or only a
command is **verified as the first task of the surface story**; if no event carries it, `catalog`
emits one (an additive event in `catalog`'s contract) — not a periodic reconcile, which would make
SC-005's freshness bound a timer. A channel's currency set change is a kernel write; P1 bumps from
the sales-channel write path through the platform's existing lifecycle pub/sub if it carries channel
updates, else adds an event (task 1 of the channel story verifies which).

## R10. Precedence configuration (FR-021–FR-023)

**Decision.** `price_list_precedence` (one row per version) seeded by the conversion migration with
version 1 = HY, `category_before_attribute = true`, `depth_mode = within_cell`. A pure
`validatePrecedence` (D-287 §5.6 I1–I5) and the four preset constants ship in P1 because the
resolver and its exhaustive tests need them; the write path is **absent** (FR-023: a change is
refused) until P3. The resolver reads the active version through a per-generation memo.

**Rejected.** A manifest setting: §5.6 rejects it (`hidden` does not stop a generic write).

## R11. Contracts and API versioning (FR-037, Principle II)

**Decision.**
- **Admin HTTP**: a new resource `/api/v1/admin/price-books/…` (contracts/admin-price-books-api.md).
  The old `/api/v1/admin/price-lists-engine/…`, `/api/v1/admin/pricing/rule-targets/…` and
  `/api/v1/admin/products/:id/resolved-price` are **removed in the same release**. Their only client
  is this repository's admin, which P2 rewrites; no other module or app calls them (grep of
  `packages`, `admin`, `storefront`, `backend/src`, 2026-10-21). The display-mode routes
  (`/api/v1/admin/pricing/display-mode-overrides…`) are unchanged.
- **Storefront HTTP**: `GET /api/v1/storefront/products/:id/resolved-price` keeps its path; its
  response gains `variantId` input and `compareAt`/`source` fields — additive.
- **Packages**: `@endora-commerce/contracts` drops the Application-rule schemas,
  `evaluateApplicationRule`, the bracket and matrix-entry v1 shapes, and changes
  `PricingEngineResult`/`ListingPrice`/`LinePriceResult` — **`minor` changesets** (the breaking level
  in 0.x, D-225, `specs/conventions/release-intent.md`) on `@endora-commerce/contracts`,
  `@endora-commerce/mod-price-lists`, `mod-catalog`, `mod-carts`, `mod-orders`, `mod-organizations`,
  `mod-product-feeds`, `mod-search`, `mod-comparisons`, `mod-quote-requests`, each body naming the
  old call and the new one.

**Rejected.** `/api/v2/admin/price-lists`: the platform has no `v2` prefix anywhere, and a new
resource name states the new concept (a book is not the old list).

## R12. Release coupling with P2 (Q-A = C)

**Decision.** `feat/160-pricing-model-v2` is the **release branch** for P1 and P2. P1's stories
merge into it; P2 (`/speckit.specify` 161 or as numbered then) branches from it and merges back; the
docs phase (FR-048) runs last on it; **one** pull request goes to `master` when P2's acceptance
passes. `master` never holds the new API without the new editor or the old editor without its API.
The branch is rebased on `origin/master` at each story boundary to keep the drift small.

P1 deletes the old admin screens' code (they cannot work against the removed API) and leaves for P2
the complete admin API, the contracts, the i18n namespace, the permission codes and the palette
action stubs listed in `plan.md` *What P1 leaves ready for P2*.

**Rejected.** Merging P1 to `master` behind a flag: a flag would have to keep the old API and
screens alive, which is the compatibility phase D-287 §8 removes.

## R13. Demo reseed (FR-044, N12)

**Decision.** The demo composition stops calling `DefaultPriceListMigrator`
(`packages/demo-composition/src/composition.ts:976-986`) and the catalogue demo stops writing
`defaultPrice` (`CAT/backend/demo/seed.ts:184`, `rows.ts:194`). Base prices are written by a
`price_lists` demo step through `price_lists`' published install surface (the owner seeds its own
rows, `module-migrations.md` item 4a). E1–E3 need: the existing *Screws* category
(`CAT/backend/demo/rows.ts:61`), a `color` attribute flagged `isPriceRule` with a red value (the
catalogue demo already generates colour values, `rows.ts:169`; the flag is set by `catalog`'s demo
step), a *VIP* customer group with *Acme B2B (demo)* in it (each by its owner's demo step), a product
*Screws 0200* priced 100 PLN and the books of `worked-examples.md` §10.2–§10.4. The scenarios are
alternatives (owner, 2026-10-21): E3's books are seeded active, E1's and E2's as drafts. A demo test
prices E3 after a reset, then E1 and E2 each with only its own books active (SC-007).

**Demo currency (owner ruling 2026-10-22).** The demo seeds base prices in **PLN only**. The old
Default list copied one amount into every currency a channel offered; a base price is per currency
and is never converted (K1.3), and an EUR base book the demo created would be a system book that a
`demo reset` cannot tell from the operator's own, so it could neither withdraw it nor leave the
database as the reset found it. An EUR view of the demo therefore shows its products unpriced.

## R14. Documentation rebuild (FR-048, SC-010)

**Decision.** The last phase of the release branch, after P2: rewrite
`packages/modules/price_lists/docs/price_lists.md` (user + developer sections), regenerate the
module reference (`composer:generate` renders `docs/docs/module-reference/price-lists.md` from the
manifest), and rewrite the pricing passages of the pages that describe how a price is obtained
(`plan.md` *Phase 9*), in English and Polish through the manual translation workflow
(`docs/docs/contributing/documentation-i18n.md`), gated by `check:docs-translations` and a grep that
returns only history notes for *Application rule*, *default price* and *price override* (SC-010).

## R15. No new dependency

Postgres, Redis pub/sub (`PricingGeneration`), BullMQ, MikroORM, Zod: all in the stack. The
exhaustive precedence tests enumerate the configuration space (924 × 2 × 2) without a
property-testing library.

## R16. A write port for the PIM price import (FR-049, owner ruling 2026-10-22)

**Decision.** `price_lists` publishes `priceBookWritePort` (`contracts/price-book-write-port.md`),
narrowed to what `pim_ergonode` called on the removed `priceListAdminPort`, mapped to price books:
read a product's base prices per currency, replace its product-level base tiers per currency
(variants untouched) or its product and variant base rows together, and list the books pricing the
product directly. It is a facade over `PriceBookService.basePrices` / `setBasePrices` and
`PriceBookReads.list({ productId })` — the admin API's own methods — so there is one write path and
one summary.

**Rejected.** Exposing `PriceBookService` itself (publishing the class); a write port taking an
arbitrary book id and rows (the PIM writes base prices only, and a book-row port would be a second
admin API without its scope and version rules); a port that refuses to create a missing base book
(the admin base-price write creates the base book of a currency on first use, and a second rule
would make the two writers disagree).

## R17. Targeted refresh of the price surface (`contracts/price-surface.md` §4, owner ruling 2026-10-23)

**Ruling.** Until 2026-10-23 `PriceSurface.markStale()` marked **every** profile stale on any
pricing write, and every catalogue and channel event did the same, so the worker rebuilt every
profile after every change. The owner ruled to implement §4's per-trigger table, not to amend it.

**Decision — marks at two granularities.** A whole-profile mark (`price_profiles.stale`,
`marked_at`, as before) and a (profile, product) mark, a row of `price_profile_stale_products`
(migration `20261023T152351_price_lists_price_surface_targeted_marks`, which also adds
`price_profiles.revision`). A writer describes its change as a `SurfaceChange`
(`PL/backend/services/surface-change.ts`) and `PricingGeneration.bump(change)` hands it to
`PriceSurface.markChanged` after the commit; the pricing cache is still cleared whole on every
bump, so the live resolver's invalidation is unchanged. All marks of one change are written in one
transaction.

| Trigger | Marked, as implemented |
| --- | --- |
| book patch (priority, dates, audience, channel set), activate, draftify, status sweep | when the book was or is `active`/`scheduled`: the products its rows select, in the profiles containing it — for a buyer book every profile whose vector holds it; for an everyone book the profiles of its currency on its channels (before ∪ after); for a base book every profile of its currency. A name-only patch marks nothing |
| book create, duplicate | nothing: a new book is a draft and prices nowhere |
| book delete | as a patch, from the rows read before the delete; buyer profiles whose vector holds the book are dropped (no buyer can be given that vector again) |
| row batch | the products the removed, replaced and written rows select, in the profiles containing the book |
| base prices (`setBasePrices`, `priceBookWritePort`) | the product, in every profile of the written currencies |
| `product.created/updated/archived/deleted.v1` | the product, in every profile |
| `category.updated.v1` | superseded by issue #3323: `contracts/price-surface.md` §4 |
| `attribute.updated.v1` | the books with rows on the attribute, as a row change of those rows (category ∩ attribute rows select their category's products) |
| `sales_channels.identity_changed`, `lifecycle_changed` | every profile of the channel, rebuilt whole; `lifecycle_changed` with `invalidateAll` (a delete that rebinds orphans) every profile |
| organization chain, customer group, customer group override | nothing: the profile memo is keyed by the chain and the group, so a moved buyer computes its new vector, which a request registers and the worker builds (§3) |
| display-mode override, `pricing.show_list_price` | nothing: the surface holds amounts, not how they are shown |
| precedence version (P3) | every profile (the default of a change that names nothing) |

"The products a row selects": a product or variant row its product; a category row (with or
without an attribute) the products assigned to the category — the resolver matches a category row
on the product's own assignments — through `catalogCategoryReadPort.listProductIdsInCategory`; an
attribute-only or an all-products row **every** product, which rebuilds the targets whole (which
products carry an attribute is not a question `catalog`'s ports answer without reading the
catalogue). Above 10 000 products a change rebuilds its targets whole rather than marking each.

**Where this reads wider than §4's table, and why.** §4 says a base price concerns "the everyone
profiles of that currency, for the product (and every profile whose rows are percentages of it)",
and a product event "the products concerned, in every profile". A buyer surface stores only the
products whose answer **differs** from the everyone surface's, so a buyer profile must be re-checked
for a product whenever the everyone row moves and the buyer's own books can price that product —
fixed rows included, not only percentages: a buyer's fixed 90 equal to the old everyone price is
stored as no row, and must become a row when the everyone price moves to 100. So an everyone-level
change marks the everyone profiles for the product, and of the buyer profiles of the same currency
(and channels) those **whose books may select the product or whose served surface holds a row for
it**; any other buyer resolves the product over exactly the everyone profile's books and answers
what it answers, before and after. That is the narrowest correct set; it contains the contract's.

**Worker.** A pass reads its work in one statement — the never-built and stale profiles and every
mark, with their ids — and does it: a never-built or stale profile is built whole (the next
generation beside the served one, swapped in one transaction, §3); a marked one has only its marked
products re-resolved and their rows of the served generation replaced in one transaction under the
profile's advisory lock, moving `revision`, which keys the read path's coverage memo and its
same-builds check in place of `serving_generation`. A reader's statement sees the surface before or
after either kind of swap, never a mix. Every everyone profile of the pass is done before any buyer
profile — never-built first within each — because a buyer surface is stored as its difference from
the everyone surface and must be compared with the everyone surface this pass leaves (§4 says
"never-built first, then the stale ones (everyone before buyer)"; ordering the buyer's never-built
build after a pending everyone refresh is what keeps that difference right). A pass deletes only
the marks it read, by id — a mark is only ever inserted, a second write being a second row — so a
write landing during a pass is done by the next one, and a writer and the worker never lock the same
mark. A whole build of a buyer profile resolves only the products its own books can select (the
same reasoning as above), not the catalogue. Passes repeat while a pass finds work.

**Rejected.** Writing a whole next generation for a targeted refresh (copying every unchanged row
of the profile to change a few: 50 000 rows per refresh of an everyone profile, and the same per
all-products buyer profile, per write); keying the marks by `(profile, product)` with an update of
`marked_at` on a second write (a burst of writes and a refresh then lock the same rows in opposite
orders and deadlock); marking every buyer profile of a currency for a product (correct, but a bulk
import then re-resolves every product in every profile).

**Measured** (2026-10-23, `backend/test/perf/price_lists/price-surface.bench.ts`, idle developer
machine, the R7 fixture with 202 built profiles — 1 131 693 rows, 269 MB). Write → visible in the
sort: an everyone book row 0.43 s and a base price through `priceBookWritePort` 0.43 s (31 profiles
marked and refreshed — the everyone profile, the 20 all-products buyers and those whose books or
rows reach the product — 171 untouched, none rebuilt whole), an organization book row 0.20 s (1
marked, 201 untouched), a `product.updated.v1` 0.49 s. A PIM-like import of 3 000 products (a
`product.updated.v1` and a base price each, bursts of 500) ran at 6.9 products/s with the worker
beside it; 29 probe writes during it were visible after p95 0.50 s, max 0.55 s. SC-005's 60 s holds
everywhere. Recorded: the whole build of the 197 new profiles 241.3 s, a full rebuild of all 202
274.7 s (the input to P3's precedence flow). Page p95 on the five-buyer scenarios stays ≤ 27.4 ms.

**Found by the measurement.** The first price-sorted page of an all-products buyer took 428 s:
`price_profile_prices` had been analysed while empty, and the coverage check's `not exists` was
planned as a nested-loop anti join filtering every buyer row per everyone row. A scalar probe
still took 47 s (served from the ordering index, a range scan per probe). The coverage check now
compares the two surfaces' product ids in memory, and a whole build that writes a large share of
the table (or into one with no statistics) analyses it inside its own transaction;
`backend/test/integration/price_lists/price-surface-plans.test.ts` holds both. Earlier runs hid it
because a slower whole build left autovacuum time to analyse the table first.

## R18. A pinned feed publishes only a book that prices an anonymous buyer now (FR-029, owner ruling 2026-10-23)

**Ruling.** A feed pinned to a book gets prices only while the book is active and inside its
schedule window at generation time; otherwise it publishes no prices for it, and the admin shows a
warning on the feed. Before the ruling `namedBookPrices` ignored the book's status, schedule,
channel binding and audience, so a feed pinned to a draft or expired book kept publishing.

**Decision — the four conditions** (`BookPricing.namedBookPublishability`, one statement plus the
channel's currencies; `namedBookPrices` answers nothing while it says no):

| Condition | Why | Reason when it fails |
| --- | --- | --- |
| `status ∈ {active, scheduled}` | the ruling | `not_active` |
| `starts_at ≤ now < ends_at` | the ruling; evaluated at generation time, not at the status sweep (FR-047) | `outside_schedule` |
| bound to the feed's channel, the channel offering the currency | FR-029 says "that book's rows **for its channel** and currency"; a book applies on a channel only through its bridge (Principle XII, FR-003, FR-011) | `not_on_channel` |
| audience `everyone` | a feed is fetched by a provider, which is nobody's buyer (the unpinned path resolves as a guest for the same reason, `product_feeds.md` *Prices in a feed*); an organization's or a group's price reaching a file anyone with the link can read is the leak Principle XI forbids | `audience_restricted` |

A base book is channel-independent and always active (D-287 §5.1): it publishes whenever its
currency is the feed's. A book in another currency (`currency_mismatch`) or none (`not_found`)
prices nothing. The reasons are `pinnedPriceBookUnpublishableReasonSchema` in
`@endora-commerce/contracts`; `pricingService.namedListPublishability` answers them, and the
admin feed row carries `pinnedPriceBookWarning` (the reason, or `null`), which the feed page shows
as a warning in English and Polish.

**Also decided — the catalogue price is the channel's without the pinned book.** Once only
everyone books publish, a pinned book is itself one of the books a guest's catalogue tier is
resolved over, so its percentage rows were taken off its own result (a base price of 50 and a
pinned everyone book's −10 % gave 40.50, not 45). The reference is now the guest resolution over the channel's
books minus the pinned one.

**What a run does when the book does not apply — withdraw the published file** (owner ruling
2026-10-23, the question this section first left open). The file a pinned feed last published
carries the book's prices, which no longer apply, so it must not keep serving. That is not a failed
run, and FR-035/FR-038's "the previous file keeps serving" is a rule about failed runs:

- **When.** `FeedGenerationService.prepare` asks `pricingService.namedListPublishability` once per
  run of a pinned feed, after the configuration checks (template bound, channel resolvable, selection
  compilable, storefront URL) and before the catalogue is walked. A misconfigured feed therefore
  still fails as it did and keeps its last good file; a withdrawal costs one statement and writes no
  artefact.
- **What the run records.** Status `withdrawn` (new in `feedRunStatusSchema`) and
  `withdrawalReason` (new column `product_feed_runs.withdrawal_reason`, on the run summary and
  detail), one of the six reasons above; `failureCode` stays `null`, no failed-run notification is
  raised, and neither retention nor delivery runs. The admin feed row keeps
  `pinnedPriceBookWarning`, and the feed page adds that the file was withdrawn while the last run
  is `withdrawn`.
- **What the URL answers.** `FeedRunService.finish` moves `published_artefact_id` to `null` in the
  same statement as the terminal status, so the public route takes the path it takes for a feed
  never generated — `404` with the one not-available body (`isFeedPubliclyServable`). No new
  response exists. The run also drops the process's cached public answers for the feed's tokens; a
  cache entry another process holds lives at most its 60 s TTL, as after a publish.
- **The withdrawn file.** Detached, not deleted: its `feed_artefacts` row and its bytes stay
  together, still downloadable from the run that produced it, and FR-052's retention purges it
  beyond the newest *N* after the next publish. Nothing is orphaned, and nothing about the run
  history is destroyed by a book's dates.
- **When the book applies again** the next run publishes as usual and moves the pointer.

A switched-off `price_lists` is a presence answer, not a withdrawal: `ModuleDisabledError` reaches
the run's caller as it does for every other gated port (Principle XVII), and an ordinary error of
the read is a failed run (`internal_error`) that keeps the last good file. Tests:
`IT/product_feeds/pinned-book-withdrawal.test.ts` (withdraw, the never-generated answer, publish
again, and both genuine-failure paths keeping the file) and
`packages/modules/product_feeds/src/backend/services/pinned-book-withdrawal.test.ts` (the branch, the presence answer, an unpinned
feed never asking).

**Rejected — keeping the last file** (the behaviour until the ruling): it served prices that no
longer applied for as long as the book stayed off, which is the defect the ruling names. **Rejected —
a failed run** (`skip_threshold_exceeded`, which an empty walk produced): it would keep the file by
FR-038 and notify the operator of a failure that is a book's schedule doing what it was set to do.
**Rejected — deleting the file**: the bytes are history an operator may want, and retention already
owns their removal.

**Rejected.** Publishing an audience-restricted book to a feed when the feed is "for" that
organization: a feed has no buyer identity and no organization field, and its token is a
capability anyone holding the link can use. Channel binding as a warning only: FR-029 names the
channel, and a book that does not apply on the feed's channel is not the channel's price.

## R19. A faster whole rebuild of the price surface (issue #416, `contracts/price-surface.md` §4–§5)

**Problem.** A catalogue-wide change rebuilds every profile it reaches whole (R17, §4): an
all-products or attribute-only row on an everyone or base book, a channel identity or lifecycle
event, a change over 10 000 products. On the SC-005 fixture at 201 profiles that took 270–275 s,
against the separate 300 s bound the owner ruled for 0.108.0 (§5): about 25 s of headroom.
(Since then the owner has tightened that bound to 150 s, after this work; see the end of this entry.)

**Profile.** One whole build of the 201-profile fixture, timed per phase (2026-10-24, the default
fixture, load 2.5 at the start and 4.0 at the end, the run itself included): **262.7 s**. 1.13 M
rows, almost all of them in 21 profiles that price every product (the everyone profile and 20
all-products buyers, 50 000 rows each). The 180 other buyer profiles resolve only the products
their own books select (R17), so they cost about 8 s together.

| Phase | Time | Note |
| --- | --- | --- |
| the catalogue through `catalog`'s port (`listAll`, 50 000 hydrated products) | **79.4 s** | read again for each of the 21 profiles: 3.8 s each |
| inserts (`unnest`, 500 rows a statement, both indexes, both foreign keys) | **83.6 s** | 74 µs a row |
| resolution (`resolveListing`, 500 products a batch) | 76.5 s | below |
| — category assignments, variants, rows | 21.5 / 10.0 / 12.5 s | one call each per batch |
| — the display-mode chain (product step, viewer tail) | 14.2 + 4.7 s | the surface stores no display mode |
| — the resolver itself (pure JS) | 4.1 s | |
| — channel offer, precedence, eligible attributes | 6.0 s | |
| the everyone surface's rows, for a buyer's comparison | 11.5 s | |
| `ANALYZE`, dropping the old generation, the swap, the commit | 1.2 s | |

The SQL reads, the inserts and the hydration of the catalogue, not the resolver, are what a
whole build spends its time on.

**Decision — changes that need no contract change, no new connection and no new dependency.**

1. **A cheap, fresh catalogue read per build.** `catalog`'s product read port answers products
   the way pricing resolves them: `listPricingRefs()` and `findPricingRefsByIds(ids)`, which return
   `{ id, attributeValues }` for the products `listAll()` and `findByIds()` answer, from one
   statement and with no entity hydration. A whole build reads it at its own start, as before.
   The first version of this entry shared one read between all builds of a pass instead. The review
   of #424 rejected that: the snapshot stretched three staleness windows from one build to the
   whole pass (below).
2. **The surface's resolution skips the display mode.** `BookPricing.resolveProfileListing` is
   `resolveListing` for a fixed profile, with the same lines, variant ranging and resolver, but
   without the display-mode chain, which the surface never stored. The engine's batch core takes
   one explicit mode: a `viewer` resolution carries the display-mode step and may be cached; a
   `surface` resolution has no display mode and never touches the cache.
3. **The next batch resolves while the previous one is written.** Resolution reads on pool
   connections and the insert runs on the build's transaction connection, so they overlap. A
   buyer's comparison rows, the everyone surface's served rows, are read on a pool connection
   beside the resolution. Writes stay one at a time and in order. A failure of a write or of a
   resolution, in any batch, fails the build, and a failed write fails it at once rather than
   after the batch resolving beside it. The transaction rolls back and nothing is swapped. The
   profile keeps serving what it served, and keeps its mark.

**What the review of #424 found in the per-pass snapshot**, and what replaced it:

- *(a) a product deleted mid-pass* was still priced by a later build. Its insert failed on
  `price_profile_prices_product_id_foreign`, and the error aborted the pass. Now every build
  reads the catalogue itself. A product deleted between a build's read and its insert
  (`23503` on that key) rolls the build back, and the build runs again on a fresh read, at most
  three times. If its products still vanish, the build fails the pass: nothing swapped, every
  mark kept, no later profile of the pass built, and the job fails so the queue's own retry runs
  it again. A first version skipped the profile and went on instead. Review 2 of #424 showed that a
  skipped everyone profile let its buyers build against the stale everyone surface. It also
  completed the job, so nothing re-ran the kept marks, and every buyer re-tried the failed everyone
  build. Failing the job needs one more change: a failed job was kept, and since every request uses
  one fixed job id, which BullMQ refuses while it holds it, the kept failure swallowed every later
  request. Failed jobs are now removed and logged. Failing all three attempts needs a delete to land
  inside each attempt's one-build window; an attempt settles the reads a failure left in flight
  before the next starts. The existence check is the foreign key itself:
  `price_lists` may not name `catalog`'s table in SQL (`check:module-boundary`), and a savepoint per
  batch would put about a hundred subtransactions into one whole build, past PostgreSQL's
  per-backend subtransaction cache. No index was added: the retry needs none.
- *(b) a whole-profile mark landing after the snapshot* was cleared, unseen, by an everyone build
  no pass asked for (`#everyoneServed`), whose cutoff was read inside its transaction. Such a
  build now reads its cutoff before it reads the catalogue.
- *(c) attribute values* from the snapshot were resolved against categories, variants and rows
  read fresh. Now they are read at the start of the build that resolves them. A change committed
  during a build marks its products, and the next pass does those marks.

The generation swap, the advisory lock per profile, the marks cleared by id and the
everyone-before-buyer order are untouched. Every row is still computed by the resolver the cards
use. The tests were red before the changes they hold:

- `PL/backend/services/price-surface.whole-build.test.ts`: a scripted database whose transaction
  rolls back, with the product key and the swap's cutoff. It covers a product deleted after an
  earlier build of the pass, a product deleted between a build's read and its insert, a profile
  whose products keep vanishing (the pass fails; nothing of the channel built after it; three attempts in
  all, not three per buyer), a retry waiting for the reads its failed attempt left, attribute values
  changed mid-pass (resolved by the later build;
  the mark done by the next pass), a whole mark after the read of a build no pass asked for, the
  overlap on the everyone and the buyer path, a failed write failing at once, and a failed
  resolution, each with no swap and no unhandled rejection.
- `PL/backend/services/book-pricing.profile-listing.test.ts`: the same resolutions as
  `resolveListing`, with no display-mode read.
- `IT/price_lists/price-surface-vanished-product.test.ts`: a product deleted on the real
  database while the first whole build writes; the pass completes, no row is left for it, and
  every sorted surface equals the live cards.
- `IT/catalog/product-pricing-refs.test.ts`: the projection answers what `listAll` and
  `findByIds` answer.
- The identity tests are unchanged and green: `price-surface-identity`,
  `price-surface-targeted-refresh`, `price-surface-refresh`, `price-surface-plans`,
  `catalog/price-sort-viewer-scope` and `catalog/price-walk-continuation`.

**Measured** (`backend/test/perf/price_lists/price-surface.bench.ts`, same machine, same day, the
default fixture; each run started only after the 1-minute load had stayed below 3 for a minute;
the load figures include the bench itself):

| Scenario | Before (load 1.2 → 1.5) | After (load median 2.35, max 3.5) |
| --- | --- | --- |
| whole build of the 200-profile fixture | 281.9 s (201 profiles) | 75.8 s (197 new profiles beside 5 built) |
| an all-products −30 % row on the everyone book → visible | 275.64 s | **84.84 s** |
| `sales_channels.identity_changed` → visible | 273.47 s | **83.23 s** |
| full rebuild of every profile | 277.6 s (201) | 84.0 s (202) |
| targeted writes → visible: everyone row / organization row / base price / `product.updated.v1` | 0.20–0.49 s (R17) | 0.50 / 0.19 / 0.35 / 0.37 s |
| PIM-like import probes, p95 / max | 0.50 / 0.55 s (R17) | 0.40 / 0.51 s |
| page p95, every buyer, first / desc / range | ≤ 27.4 ms (R17) | ≤ 7.2 ms |

The "after" column is one run of the whole bench, with every scenario green. The first version of
this entry, with the per-pass snapshot, measured 90.89 s and 90.62 s. After review 2 of #424
(vanished products fail the pass; one array parameter for `findPricingRefsByIds`), a re-run of the
200-profile, targeted and catalogue-wide scenarios (load median 2.04, max 3.57; 201 profiles) gave
89.86 s and 84.08 s, a full rebuild of 87.7 s and targeted writes of 0.19–0.39 s, all within the
budgets.

SC-004 (`catalog/listing-price-viewer-cost.bench.ts`, three runs, load 0.5–1.2): statement counts
are unchanged (anonymous 20 cold / 16 warm, signed-in 24 / 23). p95 is 23.6–25.0 ms anonymous and
28.1–29.4 ms signed-in, against 24.2 and 25.2 ms in T173. That is not this change: two runs of the
same tree with the three changed packages at `origin/master` measured 23.6 and 37.7 ms anonymous,
and 40.4 and 29.2 ms signed-in.

**What a build spends its time on now** (the per-phase timing of the first version, 201
profiles, 95.0 s): the inserts 75.7 s, overlapped with resolution 50.6 s, the everyone rows
10.5 s and 12.9 s spent waiting for a write. A whole build is bound by its inserts.

**Considered and rejected or deferred.**

- *A larger batch* (2 000 products): 100.6 s against 95.0 s at 500, no gain once batches
  overlap. The batch stays 500.
- *Sharing one catalogue read between the builds of a pass*: it saved about the same time as
  the lean read does, and opened the staleness windows above.
- *Parallel profile builds*, as concurrent builds within a pass or several worker concurrency
  slots: **rejected by the owner (2026-10-24)**. A build holds its transaction connection for the
  whole build and its resolution needs another. A write-bound build needs concurrent writers to
  gain, which means more long-held connections from the pool the worker shares.
- *A targeted diff of all-products and attribute-only rows*: such a row may select any product,
  so every product must still be resolved. A diff saves only the writes of unchanged rows, and it
  would replace the swap of a whole profile with in-place updates of up to every row.
- *Building buyer profiles incrementally from the everyone surface*: a buyer's whole build
  already resolves only the products its own books select (R17). What remains is the
  all-products buyers, which is R7's profile factor, a change to the read path. Its trigger
  (10 M rows) is not met.
- *Cheaper writes*: COPY needs a new dependency (Principle IV). Unlogged staging or dropped
  indexes do not apply, because the next generation shares its table with the served one.
  Dropping `price_profile_prices_product_id_foreign` in a measurement-only run took the build
  from 95.0 s to 80.2 s; **the owner kept the key (2026-10-24)**. That key's delete cascade has
  no index leading with `product_id` (read from the schema, not measured); it is tracked
  separately.

**The bound, after this entry** (owner ruling 2026-10-24, spec Clarifications Session
2026-10-24). SC-005's catalogue-wide bound is **≤ 150 s at 200 built profiles**, down from 300 s.
The bench asserts it (`PERF_SURFACE_CATALOGUE_WIDE_MS`, default 150 000). At 84.84 s the largest
measured case leaves about 65 s.
