# Implementation Plan: Category URL keys per sales channel and language

**Branch**: `feat/214-category-url-keys` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/214-category-url-keys/spec.md`; issue #2670 (owner approval to build, 2026-12-17).
**Measured against**: `origin/master` `d7693f88`, re-checked at `f3825832ea` for the review of
`819af306ad`; spec 213 at `origin/feat/213-url-redirects` `c128a4ab28` (the approved, merging head;
earlier reads at `57bf65b1` and `f7982b61`). Every file cited was read at those commits.
**Rulings**: Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override —
OQ-1 – OQ-5 (spec.md § *Rulings*). The owner's direction is that breaking changes belong in now,
while adoption is low: the feature is delivered and marked **breaking** (research R-8, R-16).

## Summary

Categories get the product's URL key model inside `catalog`: the existing `slug` becomes the
**Global key** (now unique among live categories), and a new `category_url_keys` table holds
**Channel** and **Channel × language** keys; the effective key is the narrowest (research R-1, R-3).
Keys are flat — `/c/<key>`, one segment (R-2).

- **Resolution** moves to a backend endpoint, `GET /api/v1/catalog/categories/resolve/:key`, the
  product resolve's twin: effective key ⇒ the category; another current key ⇒ 308; a key of another
  channel language ⇒ 307; else 404. The storefront category page uses it and renders by id (R-4).
- **Emitters** use one seam, `categoryPath` / `categoryLogicalPath` in `@endora-commerce/contracts`.
  Read shapes keep `slug` = Global key (it is an identifier for filters, search and stored links)
  and **add** `urlKey`, from which a consumer builds the link with `categoryLogicalPath` (no path on
  the wire (owner ruling, 2026-12-18)); `seo` and `megamenu` read effective keys through a new
  `catalogCategoryReadPort.effectiveUrlKeys` (R-6).
- **One writer**, `CategoryUrlKeyService.lockAndCheck`, for the admin create/update, the command
  port's new `setUrlKeys`, and the categories file — advisory locks, invariants under the locks,
  interactive vs integration mode (R-7).
- **Former keys go through spec 213**: no category redirect table and no move event. Spec 213
  observes category addresses through its catalog `category` source, which 214 feeds with three
  address functions (`categoryStorefrontPaths`, `listCategoryStorefrontPaths`,
  `classifyCategoryPaths`), and is triggered by `category.url_keys.updated.v1` /
  `category.updated.v1` plus its own 15-minute sweep (R-5, R-10). On the storefront 213's public map
  runs first (automatic rules compiled out while the address is live), then 214's resolve, then 213's
  lazy branch only on 404 — one hop (contracts/ports-and-events.md §6; the edits 213 needs are §7).
- **Upgrade**: one `catalog` migration creates the table, brings every live slug into the key grammar
  (the categories file never enforced it — review B1), de-duplicates on the result (the category the
  storefront showed keeps its slug — ruling OQ-1), flags tie-decided renames (S1) and swaps the
  per-parent unique index for a global one.
  No served address stops working (R-8): a duplicate renamed was unreachable at its address; a
  normalised slug's old spelling answers a catalog-owned 308 to its current effective address (R-21, ruling OQ-5); a tie is
  flagged for the operator. Every change is recorded in `category_upgrade_slug_renames` with its
  reason and echoed as a migration NOTICE; the category panel shows it; catalog's boot announces
  each changed category once, through a chunked queue job enqueued at boot, so search, menus,
  sitemaps and spec 213 catch up (R-22).
- **Redirect-shadow warning** (ruling OQ-4a, R-19): while `url_redirects` is present, a new key
  whose address is the exact source of a redirect rule asks the admin for confirmation and is a
  per-row warning in the file; through an optional `degrades-without` port, absent ⇒ no warning.
- **Release gate** (ruling OQ-4b, R-20): 214 never ships in a release before 213's automatic
  redirects — see § *Release gate*.
- **Admin**: a section of the category panel, saved with it; **file**: `urlKey@<channel>` and
  `urlKey@<channel>/<language>` columns with the product grammar (R-11, R-12).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2 (repo baseline).
**Primary Dependencies**: existing only — Fastify, MikroORM (PostgreSQL), Zod, the Command Bus, React
19 admin with `@endora-commerce/admin-kit`, Next.js 15 storefront. **No new dependency.**
**Storage**: PostgreSQL — two new `catalog` tables, `category_url_keys` and the upgrade record
`category_upgrade_slug_renames`; one index swap on
`categories`; `btree_gist` already installed. No Redis structure added (megamenu's existing cache is
invalidated, not extended).
**Testing**: Vitest — co-located `catalog` tests (`packages/modules/catalog/src/**/*.test.ts`),
`packages/contracts/src/category-url-keys.test.ts`, `import_export` adapter tests, `megamenu` and
`seo` unit tests, backend contract/integration suites (`backend/test/{contract,integration}/catalog/`,
`…/import_export/`, `…/seo/`, `…/megamenu/`), a migration test on a seeded database
(`backend/test/integration/catalog/category-url-keys-migration.test.ts`), storefront tests
(`storefront/test/…` for resolution, metadata, the emitter guard), one perf bench
(`backend/test/perf/catalog/category-url-key-resolve.bench.ts`).
**Target Platform**: backend API; storefront render runtime; admin SPA.
**Project Type**: modular monorepo; no new module; touched: `packages/contracts`, `catalog`,
`import_export`, `seo`, `megamenu`, `packages/cms-components`, `storefront`, docs.
**Performance Goals**: resolve p95 < 20 ms backend at 20 000 categories × 5 channels × 4 languages;
tree response ≤ +25 % bytes (SC-003, amended 2026-12-18); 5 000-row file with 4 key columns < 30 s (SC-006).
**Constraints**: zero address change on upgrade for reachable categories (SC-001); no change of any
existing field's meaning; no dependency on `seo` or `url_redirects` for current-key redirects.
**Scale/Scope**: ~12 catalog files, 1 migration, 2 contracts files, 1 adapter, 2 small consumers
(`seo`, `megamenu`), ~8 storefront files, 2 `cms-components` files, 1 admin panel section.

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1 design and after the review of `819af306ad` — **passes**,
with one recorded XIII exception (§ *Complexity Tracking*).*

| Principle | Verdict | How |
| --- | --- | --- |
| I. Modular architecture (NN) | Pass | `catalog` owns keys, tables, migration, resolve, i18n, tests. `seo`/`megamenu` read through `catalogCategoryReadPort` (already resolved by both); `import_export` through `catalogBulkImportPort`; spec 213 through an event and its own registry. The shadow warning reads `url_redirects` only through its published `urlRedirectRuleReadPort` type and container name, declared `degrades-without` in catalog's manifest; `url_redirects` gains no dependency on `catalog`. No foreign internals imported. |
| II. API-first | Pass | Zod schemas first in `packages/contracts/src/category-url-keys.ts` and `catalog.ts`; every change additive (contracts/*.md). |
| III. TDD (NN) | Pass | tasks.md orders a failing test before every implementation task; every FR maps to a test (tasks.md § *Traceability*). |
| IV. YAGNI, minimal deps | Pass | No dependency, no setting, no new module, no category redirect table, no `PUT` route, no hierarchical mode. |
| V. TypeScript / VI. Naming (NN) / VIII. English (NN) | Pass | `category_url_keys`, `CategoryUrlKey`, `category.url_keys.updated.v1`, `category.url_keys.set`; migration named by the scaffolder; artefacts in English. |
| VII. SEO | Pass | Per-language canonical and alternates, one sitemap URL per language on the effective key; pages stay SSR; redirects are 308/307 as for products. |
| IX. UI reuse | Pass | admin-kit `EditorSection`, `Table`, `ScopedField` (the product editor's inherit control), `Input`, `Badge`; the existing panel and its save; no new primitive. |
| X. Queue consumers | Pass | Keys are written synchronously. The one repeatable bulk step — announcing the upgrade's renames — is a chunked BullMQ job after `quote_requests/…/rfq-expiry-sweep-worker.ts`, enqueued once at boot, consumed only where workers run (research R-22). |
| XI. Multi-tenant (NN) | Pass | `@GlobalEntity()` channel-scoped configuration like `product_url_keys`; no organisation path exists or is needed (research R-15). |
| XII. Channel scoping (NN) | Pass | Resolve reads the kernel-resolved request channel, fails closed; keys are rows of `catalog`'s own table keyed by channel; no bridge is read by hand (ruling OQ-2 keeps membership semantics unchanged). |
| XIII. Command Bus auditing (NN) | Pass, one recorded exception | Every key write is inside `category.create` / `category.update` / `category.url_keys.set` / `category.delete` / `catalog.categories.import`; before/after carry keys (data-model.md §6). The migration's data step writes `categories.slug` outside the Command Bus — recorded in § *Complexity Tracking*, with the rename table as the audit substitute. |
| XIV. Entity-agnostic extensibility | Pass | Keys are a first-class address model, not a "field"; spec 213's open `entityType` is used, nothing hard-codes categories into `url_redirects`. |
| XV. Untouched core / overlay | Pass | A deployment customises addresses by data (keys) or by an overlay registering its own 213 address source; nothing requires editing core. |
| XVI. Command palette | Pass | No new screen; the category tree's existing palette action reaches the panel. |
| XVII. Operator-toggleable (NN) | Pass | `catalog` is non-deactivatable; every consumer subscription is `ctx.subscribe` (gated); behaviour with `url_redirects`, `seo`, `megamenu`, `import_export`, `cms`, `search` off is specified and tested (research R-13). The `urlRedirectRuleReadPort` is resolved per use only after `effectiveState.isPresent('url_redirects')`, never in a `catch`; with `url_redirects` off a save asks nothing and a file reports no shadow warning — as if it were never installed (R-19). |

Routed checklists applied: composition (port methods published in the existing registrations, no
new edges; subscribers via `ctx.subscribe`), activation (off-state tests, R-13), migrations
(scaffolded, registered, owner-only writes, rename record, R-8), admin surfaces (no new permission/palette/nav;
the panel's one save, the shadow confirmation inside it), audit state (full values, platform-global), i18n (catalog bundle `en`+`pl`,
backend-translated errors with codes), documentation (catalog module pages + `docs/i18n/pl/`
copies, upgrade note), contract surface (additions only, R-16), release intent (a changeset per PR; `minor` with a *Breaking* paragraph — `major` is refused in 0.x, D-225).

## Project Structure

### Documentation (this feature)

```text
specs/214-category-url-keys/
├── spec.md
├── plan.md
├── research.md            # R-1 – R-22
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── admin-api.md
│   ├── storefront-api.md
│   ├── ports-and-events.md   # §4 address functions, §6 check order, §7 edits spec 213 needs, §8 shadow port
│   └── csv-format.md
├── checklists/requirements.md
└── tasks.md
```

### Source code touched

```text
packages/contracts/src/
├── category-url-keys.ts            # NEW: key schema, categoryPath, categoryLogicalPath, resolve + admin schemas, write outcome
├── catalog.ts                      # CategoryNode + productDetail.categories (+urlKey); request schemas (+channelUrlKeys);
│                                   # CatalogCategoryReadPort.effectiveUrlKeys; CatalogCategoryCommandPort.setUrlKeys;
│                                   # CategoryImportRow (+id, urlKeys); categoryUrlKeysUpdatedEventSchema
├── import-export.ts                # doc comment of fieldErrors widened to categories
└── errors.ts                       # CATEGORY_URL_KEY_TAKEN, CATEGORY_NOT_FOUND, CATEGORY_URL_KEY_SHADOWS_REDIRECT
packages/modules/catalog/
├── src/migrations/<scaffolded>_catalog_category_url_keys.ts   # NEW
├── src/backend/entities/category-url-key.entity.ts             # NEW
├── src/backend/entities/category-upgrade-slug-rename.entity.ts # NEW (ruling OQ-1)
├── src/backend/services/category-redirect-shadows.ts           # NEW: findRedirectShadows over the optional port (ruling OQ-4a)
├── src/backend/workers/category-upgrade-announce-worker.ts      # NEW: chunked announce job + queue factory; boot only enqueues (research R-22)
├── src/backend/entities/category.entity.ts                     # doc comment
├── src/backend/services/category-url-key.service.ts            # NEW: the one writer + read for the admin
├── src/backend/services/category-storefront-paths.ts           # NEW (or 213's, same signatures): paths, paged list, live classification
├── src/backend/services/category-url-key-resolution.service.ts # NEW: resolve
├── src/backend/services/url-key.service.ts                     # lockUrlKeys gains a prefix parameter (no behaviour change)
├── src/backend/services/catalog-query.service.ts               # tree + product categories carry urlKey
├── src/backend/services/catalog-category-read.service.ts       # effectiveUrlKeys
├── src/backend/services/catalog-category-command-port.ts       # setUrlKeys
├── src/backend/services/catalog-bulk-import.service.ts         # id identity, urlKeys through the writer
├── src/backend/commands/category.commands.ts                   # create/update/delete through the writer; category.url_keys.set; events
├── src/backend/routes.public.ts, routes.admin.ts               # resolve; GET url-keys; channelUrlKeys on POST/PATCH
├── src/backend/index.ts                                        # wiring; subscriber for category.url_keys.updated.v1
├── src/manifest.ts                                             # error codes; degrades-without edge on url_redirects
├── src/admin/pages/CategoriesTree.tsx (+ components/CategoryUrlKeysSection.tsx NEW)
├── i18n/{en,pl}.json
└── docs/catalog/url-keys-and-redirects.md, docs/catalog/category-server-side-writes.md, docs/catalog.md
packages/modules/import_export/src/backend/services/adapters/categories.adapter.ts (+ categories.adapter.test.ts NEW: export writes id, round trip)
packages/modules/import_export/docs/import_export.md
packages/modules/seo/src/backend/services/sitemap-generator.service.ts, src/backend/index.ts
packages/modules/megamenu/src/backend/services/category-tree.ts, cross-module-ports.ts, src/backend/index.ts
packages/cms-components/src/components/CategoryList.tsx, CategoryGrid.tsx
storefront/app/(catalog)/c/[slug]/page.tsx, resolution.ts (NEW), app/page.tsx, app/not-found.tsx,
storefront/app/(catalog)/p/[slug]/page.tsx, app/sitemap.ts, lib/api/catalog.ts
docs/docs/upgrading-an-instance/0.116.0.md (or the open release's page) + docs/i18n/pl copies
```

**Structure Decision**: extend `catalog` (research R-1); every other touch is a consumer switching to
the new seam.

## Delivery: phases → pull requests

| PR | Ships | Depends on |
| --- | --- | --- |
| **PR-1** model, migration, writer, admin API | contracts, tables + migration (grammar normalisation, de-dup, tie flag, rename record, index swap), the upgrade announce job, `category.former_spelling.disable` and its route, the shadow 409 / warning shapes (contracts only), `CategoryUrlKeyService`, Commands through the writer, `GET …/url-keys`, `channelUrlKeys` on POST/PATCH, `setUrlKeys`, `effectiveUrlKeys`, events, error codes, docs fragment | — |
| **PR-2** resolution and emitters | resolve endpoint (with the legacy-spelling 308 and the case redirect), `urlKey` on reads, storefront page + resolution, every storefront and `cms-components` emitter, the emitter guard, `seo` sitemap, `megamenu` links + cache invalidation, perf bench | PR-1 — **must ship in the same release as PR-1** (PR-1 accepts narrower keys the storefront honours only after PR-2) |
| **PR-3** admin section | the panel section, the read-only "Former spellings (upgrade)" list with its removal (Command and route land in PR-1), the shadow confirmation dialog (against the 409 shape of PR-1; live once PR-5 lands), the upgrade-rename notice, i18n, a11y | PR-1 (PR-2 for correct previews of storefront behaviour, not for code) |
| **PR-4** categories file | adapter columns, `urlKey` alias and the both-columns refusal, id identity and the export round trip, conflict reporting | PR-1 |
| **PR-5** spec 213 interplay | 213's catalog `category` source on 214's three address functions (built in PR-1) with `category.url_keys.updated.v1` in its `changeEvents`, `notFoundOrRedirect` only after the resolve's 404 in `/c/[slug]`, end-to-end tests of observed moves and of the check order; the redirect-shadow check over `urlRedirectRuleReadPort.rulesAtSources` (degrades-without edge, admin 409, port and file warnings — it needs 213's published port type, so it cannot land earlier); the release-gate test | PR-1, PR-2 **and** spec 213's catalog source (213 PR-2) and automatic redirects (213 PR-7) |
| **PR-6** docs and upgrade note | catalog pages EN + PL, `import_export` page, upgrade note (breaking: renamed categories were unreachable before, the read-only duplicate query, the rename-record query, uniqueness, API fields, storefront) | all |
| **Integration MR** | `integration/214-category-url-keys` → `master`, one merge request | every PR above — PR-4 named by the gate itself — **and** the release gate below |

Every PR above targets `integration/214-category-url-keys`, not `master` (the same delivery shape
as spec 213's `integration/213-url-redirects`). Each PR carries its own changeset and the docs fragment for what it ships; PR-6 completes and
translates. Generated artefacts (`composer:generate`, `manifests:generate`, `pnpm install
--lockfile-only`) are regenerated in every PR that adds a migration, an entity, an error code or a
manifest field (PR-1; re-checked in the others).

## Release gate (ruling OQ-4b, research R-20)

214 **must not ship in a release before spec 213's automatic redirects** (213 PR-7). Without them a
key change on a live channel loses the old address with no redirect, and the shadow warning has no
port to call. **Nor before PR-4** routes the categories file through the one key writer: until then
the bulk import assigns a new category's slug itself (research N-1), so an import can create `Buty`
beside `buty` (`categories_slug_live_unique` is case-sensitive) or a Global key equal to another
category's key row (I-2) — acceptable on the integration branch only (review of PR #2719, item 5).
The gate has four parts, all required:

1. **Merge order** — `integration/214-category-url-keys` merges to `master` only after 213's single
   integration MR (`integration/213-url-redirects`) is on `master`; checked on the 214 integration MR
   by `git merge-base --is-ancestor <213 integration merge commit> origin/master` (T062). Since
   release PRs are cut from `master`, merge order is release order.
2. **A test that reds while the gate is open** — T061,
   `backend/test/unit/catalog/category-url-keys-release-gate.test.ts`, asserts on the composed
   registries that the `url_redirects` manifest exists, that its catalog `category` address source
   has `tracksMoves: true` and lists `category.url_keys.updated.v1` in `changeEvents`, and that
   `urlRedirectRuleReadPort` declares `rulesAtSources` (issue #2682, the 213 amendment). It is written in PR-5 (which rebases the
   integration branch onto a `master` holding 213), so the integration branch cannot reach `master`
   green while 213 is absent. Once both are on `master` it stays as a regression guard of the
   hand-off (contracts/ports-and-events.md §7). It also asserts that
   `backend/test/unit/catalog/category-url-key-writer-ownership.test.ts` names no exception for
   `catalog-bulk-import.service.ts` (part 3).
3. **PR-4 is on the integration branch** — T047 merged, so `catalog-bulk-import.service.ts` writes
   category keys only through `CategoryUrlKeyService` and its writer-ownership exception (N-1) is
   gone; checked on the 214 integration MR (T062) and by T061.
4. **Issue #2741 is merged first** (owner ruling, 2026-12-18) — it raises the platform's Fastify `maxParamLength` so a
   160-character key reaches a named-parameter route. It must be on `master` before 214's
   integration MR opens (T062). Its consequence: the category resolve route goes back from the
   wildcard `GET /api/v1/catalog/categories/resolve/*` (T026) to `GET …/resolve/:key`, with the
   OpenAPI baseline entry renamed to match.

D-198 keeps contract and integration suites off merge requests — so the guard is a **unit** test,
which `quality` does run.

**Merge order with spec 213 and the release hold** (coordinator ruling, 2026-12-18). Spec 213's
category address source (its T041b) needs 214's keys and `category.url_keys.updated.v1`, which exist
only on `integration/214-category-url-keys`, while T061 needs that source on `master`. The ruling
orders the three merges:

1. spec 213's integration MR merges into `master` **without** its T041b (the category address source);
2. then 214's integration MR (Phase 9, T062);
3. then 213's T041b **together with** 214's T061, in the MR right after 214's.

**No release is cut until all three are on `master`.** This amends part 2 above: T061 is not on the
integration branch when 214's MR merges, so it no longer gates that MR; it lands with T041b in step 3
and from then on guards the hand-off. Parts 1, 3 and 4 stand; the release hold is what keeps 214 out of
any release before 213's automatic category moves.

## Risks

- **Duplicate slugs in production data** — handled by the deterministic rename (ruling OQ-1), recorded
  per category; the upgrade note gives the read-only pre-upgrade query and says a renamed duplicate
  was unreachable before, so no live address changes.
- **Slugs outside the key grammar** (review B1) — normalised with `slugify`, old spelling kept as a
  308 (R-21). Pre-upgrade query in the upgrade note.
- **Ties in the storefront's order** (review S1) — the migration cannot know which sibling production
  showed; flagged rows, a panel notice, and a pre-upgrade query so the operator can set `sort_order`
  first. SC-001 excludes them.
- **Stale search and menus after the upgrade** (review S2) — the chunked announce job (R-22); a
  manual `search:reindex` only where `search` was off during the upgrade. Megamenu's drop and seo's
  `markAllStale` still run once per announced category (idempotent, cheap, rate bounded by the job's
  concurrency of 1); catalog's own revalidation is once per chunk.
- **One Data Cache entry per requested key** (re-review N-E) — every `/c/<anything>` a crawler or a
  scanner sends becomes its own resolve URL, and a 404 answer is cached like any other for 300 s.
  Accepted: entries are small, expire, and the cache handler evicts by size; the alternative (not
  caching 404s) would send every junk request to the backend instead. Revisit if a deployment's cache
  grows from it.
- **Integrations relying on per-parent uniqueness** — now `409`; documented as the one behavioural
  break (research R-8). The categories file reports it per row.
- **PR-1 without PR-2 in a release**, or **214 before 213** — impossible by delivery shape: every PR
  lands on the integration branch, which reaches `master` once, behind the release gate.
- **A key shadowing a redirect rule** — the operator is asked (admin) or warned (file); not a hard
  reservation (ruling OQ-4a). A rule created between the pre-flight read and the commit is not
  reported; acceptable for a warning.
- **Spec 213 and 214 both editing `category-storefront-paths.ts` and `/c/[slug]/page.tsx`** —
  signatures fixed in `contracts/ports-and-events.md` §4 and the check order in §6; whichever lands
  second adapts. 213 must list `category.url_keys.updated.v1` in the category source's
  `changeEvents` (§7 item 1), or Channel-level key changes wait for its 15-minute sweep.

## Complexity Tracking

No new runtime dependency. One recorded exception to a principle:

| Exception | Why it is needed | Substitute / simpler alternative rejected |
| --- | --- | --- |
| **XIII (NN) — the upgrade migration writes `categories.slug` outside the Command Bus** (review S7), and catalog's boot announcer emits `category.updated.v1` outside a Command | A data migration has no actor, no composed container and no Command Bus; it runs before the application composes. The announcer writes no domain data — it only announces what the migration already wrote (research R-22) | **Audit substitute**: `category_upgrade_slug_renames` — one durable row per change (category id, old slug, new slug, reason, tie, when), read back in the admin panel and by the upgrade note's queries; plus one `NOTICE` per row in the migration output. `category-url-key-writer-ownership.test.ts` excepts the migration file **by path** (one entry, this reason). Rejected: hand-written rows in `audit_log_entries` (a kernel table a Command writes — the bypass XIII forbids, R-8); replaying the renames as Commands at boot (a second deferred write of a fact the migration knows, R-8). |

The legacy-spelling 308 (research R-21) is not a principle exception; it is the one category
redirect catalog owns, allowed by ruling OQ-5 (Ruling dated 2026-12-17, made on the owner's behalf; owner informed, no override) with six
conditions. Switching one off is an audited Command (`category.former_spelling.disable`), so it
adds no second XIII exception. That action is an addition beyond the ruling, which granted a
read-only list; it is kept pending the migration session's confirmation (research R-21 point 3).

## Handoff summary for `endora-commerce-dev`

Build PR-1 → PR-2 → PR-3 / PR-4 in parallel → PR-5 when spec 213's integration MR is on `master`
(rebase `integration/214-category-url-keys` first) → PR-6 → the integration MR behind § *Release
gate*. Every PR targets the integration branch. Read first: research R-3 (invariants), R-4 (resolution order), R-5 (why no
redirect table and no move event), R-10 (the address functions and the check order with spec 213), R-6 (why `slug` keeps its meaning), R-7 (the writer), R-8 (migration). The product
implementation is the reference for everything shaped alike: `url-key.service.ts`,
`url-key-resolution.service.ts`, `storefront/app/(catalog)/p/[slug]/resolution.ts`,
`products-csv-grammar.ts`. The four rulings (spec.md § *Rulings*) are settled; R-19 (shadow warning)
and R-20 (release gate) carry what they added.
