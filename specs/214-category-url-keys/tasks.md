---
description: "Task list for feature 214 — category URL keys per sales channel and language"
---

# Tasks: Category URL keys per sales channel and language

**Input**: `specs/214-category-url-keys/` — `plan.md`, `spec.md`, `research.md` (R-1 – R-18),
`data-model.md`, `contracts/` (`admin-api.md`, `storefront-api.md`, `ports-and-events.md`,
`csv-format.md`), `quickstart.md`.
**Measured against**: `origin/master` `d7693f88`; spec 213 at `origin/feat/213-url-redirects` `f7982b61`.

**Tests**: required — Constitution III (TDD, NN). In every phase a test task comes **before** the
implementation task it proves and must be seen **failing** first. Each PR ends with its own
verification task.

**Owner questions**: OQ-1 – OQ-4 are open (spec.md § *Questions for the owner*); tasks build on the
recommendations and carry `[OQ-n]` so an answer that differs finds every task it touches.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 per-language address, US2 uniqueness, US3 upgrade, US4 admin,
  US5 file and port, US6 former keys via spec 213)
- Paths: `CON/` = `packages/contracts/src/`, `CAT/` = `packages/modules/catalog/`,
  `IE/` = `packages/modules/import_export/`, `SF/` = `storefront/`, `BT/` = `backend/test/`

## Shipping: phases → pull requests

| PR | Phases | Ships | Depends on |
| --- | --- | --- | --- |
| **PR-1** model, migration, writer, admin API | 1, 2, 3 | contracts, migration, entity, writer, Commands, admin API, ports, events, error codes | — |
| **PR-2** resolution and emitters | 4 | resolve endpoint, read fields, storefront page and every emitter, `seo`, `megamenu`, guard, bench | PR-1; **same release as PR-1** |
| **PR-3** admin section | 5 | category panel section, i18n, a11y | PR-1 |
| **PR-4** categories file | 6 | adapter columns, id identity, conflicts | PR-1 |
| **PR-5** spec 213 interplay | 7 | 213's category source on 214's address functions, check order in `/c/[slug]`, observed-move tests | PR-1, PR-2 + spec 213 PR-2 (sources) and PR-7 (automatic redirects) |
| **PR-6** docs and upgrade note | 8 | catalog + import_export pages EN/PL, upgrade note | all |

Every PR: its own changeset under `.changeset/`, its own docs fragment, and — when it adds a
migration, entity, error code, port method or manifest field — `pnpm --filter backend run
composer:generate`, `pnpm --filter backend run manifests:generate` and `pnpm install --lockfile-only`
with the generated files committed.

---

## Phase 1: Setup (PR-1)

- [ ] T001 Scaffold the migration: `pnpm --filter backend run migration:new -- --module catalog --name category_url_keys` (file lands in `CAT/src/migrations/`; do not pick a number or rename the class).
- [ ] T002 [P] Add `.changeset/2670-category-url-keys-model.md` (`@endora-commerce/contracts`: minor, `@endora-commerce/mod-catalog`: minor) describing the table, the stricter Global-key uniqueness (behavioural break, research R-8), the admin API fields, the port methods and the event.

## Phase 2: Foundational — contracts, migration, entity, writer (PR-1)

**Contracts**

- [ ] T003 [P] [US1] Failing `CON/category-url-keys.test.ts`: `categoryUrlKeySchema` (grammar, 160, normalised input), `categoryChannelUrlKeyWriteSchema` (`{ inherit: true }`, `null` refused, language optional/null), `categoryLogicalPath` (encoding), `categoryPath` (prefix on/off for the default language, non-default language — vectors copied from `product-url-keys.test.ts`), `categoryPagePathsSchema` (requires `xDefault`), `categoryKeyResolutionSchema` (discriminated, `permanent` required), `categoryUrlKeysResponseSchema`, `CategoryUrlKeyWriteOutcome` shapes.
- [ ] T004 [US1] Implement `CON/category-url-keys.ts` and export it from the package index; T003 green.
- [ ] T005 [P] [US1] Failing additions to `CON/category-events.test.ts` (`categoryUrlKeysUpdatedEventSchema`) and a schema test that `categoryNodeSchema` requires `urlKey` and `path` and keeps `slug`, and that `create/updateCategoryRequestSchema` accept an optional `channelUrlKeys` (≤ 2 000).
- [ ] T006 [US1] Extend `CON/catalog.ts`: `CategoryNode` + `categoryNodeSchema` (`urlKey`, `path`), `productDetailSchema.categories[]` (`urlKey`, `path`), `channelUrlKeys` on both request schemas, `categoryUrlKeysUpdatedEventSchema`, `CatalogCategoryReadPort.effectiveUrlKeys` and `CatalogCategoryCommandPort.setUrlKeys` with the doc blocks of `contracts/ports-and-events.md` §1–§2, `CategoryImportRow.id?`/`urlKeys?`; update `CatalogCategoryRecord.slug`'s doc comment ("the Global URL key"). Widen `BulkImportReport.fieldErrors`' doc comment in `CON/import-export.ts`. Add `CATEGORY_URL_KEY_TAKEN` and `CATEGORY_NOT_FOUND` to `CON/errors.ts`. T005 green; `pnpm --filter @endora-commerce/contracts run typecheck` passes with producers stubbed in T020/T030.

**Migration and entity**

- [ ] T007 [US3] Failing `BT/integration/catalog/category-url-keys-migration.test.ts` on a seeded database at the previous migration: (a) distinct slugs ⇒ unchanged, no key rows; (b) two live `akcesoria` under different parents, one inactive ⇒ the active one keeps it, the other becomes `<parent slug>-akcesoria` [OQ-1]; (c) both active ⇒ the one first in the tree's depth-first order (`sort_order`, `created_at`, `id`) keeps it; (d) a renamed candidate that is itself taken ⇒ `-2`; (e) a root duplicate ⇒ `akcesoria-2`; (f) a 160-character slug ⇒ cut, trailing hyphen trimmed; (g) soft-deleted duplicates untouched; (h) afterwards `categories_slug_live_unique` refuses a duplicate live slug and `categories_parent_slug_unique` is gone; (i) the exclusion constraint refuses two categories with one key on one channel and accepts it on two channels; (j) a second run is a no-op; (k) `down()` restores the per-parent index.
- [ ] T008 [US3] Implement the migration from T001 per data-model.md §2 and §5 (table, constraints, indexes, `create extension if not exists btree_gist`, de-dup in a `do $$ … $$` block, index swap, doc block stating `down()` keeps renamed slugs) [OQ-1]. T007 green.
- [ ] T009 [P] [US1] Add `CAT/src/backend/entities/category-url-key.entity.ts` (`@GlobalEntity()`, no `@Unique`, doc block with I-1 – I-4 and "the one writer is `CategoryUrlKeyService`"); rewrite `category.entity.ts`' class doc for `slug`. Register the entity in the module's entity array in `CAT/src/backend/index.ts` (beside `ProductUrlKey`); `@GlobalEntity()` is its tenancy classification (research R-15).
- [ ] T010 Run `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`; commit the migrations and entities registries.

**The one writer**

- [ ] T011 [US2] Failing `CAT/src/backend/services/category-url-key.service.test.ts` (unit, pure planning) and `BT/integration/catalog/category-url-key-writer.test.ts` (database): effective key rule (C×L → C → Global); I-1, I-2, I-3 refusals in `interactive` mode with `CATEGORY_SLUG_TAKEN` / `CATEGORY_URL_KEY_TAKEN` and `conflicts[]` naming holder id + name; same text at several scopes of one category accepted; `integration` mode skips and reports (`written: false`, `kind: 'current'`) and writes the rest; `SCOPE_INVALID` for an unknown channel or a language not offered; `{ inherit: true }` removes; an orphan row (language dropped) can be removed and keeps reserving; normalisation (NFC, case); a residual `23P01`/`23505` maps to 409; `changed: false` for a no-op; `before`/`after` lists sorted; every sales channel accepted, no membership check [OQ-2]; the 1 000-new-keys limit in integration mode.
- [ ] T012 [US2] Failing concurrency test `BT/integration/catalog/category-url-key-concurrency.test.ts`: 100 parallel writes giving two categories the same Global key, and the same Channel key, never both succeed (SC-004).
- [ ] T013 [US2] Generalise `lockUrlKeys` in `CAT/src/backend/services/url-key.service.ts` with a prefix parameter (default the product prefix; no behaviour change — the product tests stay green untouched).
- [ ] T014 [US2] Implement `CAT/src/backend/services/category-url-key.service.ts` (`lockAndCheck`, `read` for the admin GET, `effectiveKeysFor(categoryIds, channel)`), reusing `effectiveKeyAt`/`keysInChannel`; lock prefix `catalog.category-url-key:`. T011, T012 green.
- [ ] T015 [P] [US6] Implement `CAT/src/backend/services/category-storefront-paths.ts` — `categoryStorefrontPaths`, `listCategoryStorefrontPaths`, `classifyCategoryPaths` with the signatures of `contracts/ports-and-events.md` §4 (or extend spec 213's file if its PR-2 landed first — same signatures); failing-first test `category-storefront-paths.test.ts`: reachable only (inactive ancestor ⇒ absent), every sales channel × language with no membership filter [OQ-2], effective logical paths, stable paging by id; `classifyCategoryPaths` marks live the effective key, an overridden Channel key and an overridden Global key at L, and **not** a key that is only another language's effective key (resolve step 3) nor an inactive category's key.
- [ ] T016 [US2] Failing `BT/unit/catalog/category-url-key-writer-ownership.test.ts` (the `url-key-writer-ownership.test.ts` precedent): no file of `CAT/src` other than the writer writes `category_url_keys` or assigns `Category.slug` (the migration excepted). Green after T017.

## Phase 3: Commands, admin API, ports, events (PR-1)

- [ ] T017 [US2] Failing additions to `CAT/src/backend/commands/category.commands.test.ts`: `category.create` with `slug` + `channelUrlKeys` writes through the writer, refuses a taken key with nothing written, records `after.urlKeys`; `category.update` with a slug change and/or `channelUrlKeys` records `slug` and `urlKeys` before/after and `changedFields: ['urlKeys', …]`, emits `category.url_keys.updated.v1`, and `category.updated.v1` only when the Global key changed; a no-op update records nothing; `category.delete` removes the key rows and lists them in `before.urlKeys`; new `category.url_keys.set` (integration mode, outcomes, one audit entry, events). Then route the three factories through the writer and add `makeSetCategoryUrlKeysCommand` in `CAT/src/backend/commands/category.commands.ts`.
- [ ] T018 [P] [US4] Failing contract test `BT/contract/catalog/category-url-keys-admin.test.ts`: `GET /api/v1/admin/catalog/categories/:id/url-keys` (`catalog:read`; every channel × language in `effective` with `source` and prefixed `path`; `applies: false` on an orphan; 404s), `POST`/`PATCH` with `channelUrlKeys` (`catalog:write`; 409 `CATEGORY_URL_KEY_TAKEN` and `CATEGORY_SLUG_TAKEN` details per `contracts/admin-api.md` §3; 422s; one audit entry), the Polish message under `Accept-Language: pl`.
- [ ] T019 [US4] Implement the routes in `CAT/src/backend/routes.admin.ts` and `category-admin.service.ts`; declare `CATEGORY_URL_KEY_TAKEN` and `CATEGORY_NOT_FOUND` in `CAT/src/manifest.ts`' error list beside `CATEGORY_SLUG_TAKEN`, with sentences in `CAT/i18n/{en,pl}.json`. T018 green.
- [ ] T020 [P] [US5] Failing `CAT/src/backend/services/catalog-category-command-port.test.ts` additions for `setUrlKeys` (outcomes, integration mode, `SCOPE_INVALID`, 404, events) and `catalog-category-read.service.test.ts` for `effectiveUrlKeys` (every live category, every channel language, unknown channel ⇒ empty, no reachability filter); implement both in `catalog-category-command-port.ts` and `catalog-category-read.service.ts`.
- [ ] T021 [P] [US1] Subscribe `catalog` to `category.url_keys.updated.v1` (`ctx.subscribe`, revalidate `catalog:categories`) in `CAT/src/backend/index.ts`; failing-first test in the module's composition test. The event is internal: it is **not** pushed into `webhookEventRegistry` (catalog offers only its three product events), and `packages/modules/webhooks/src/backend/bridged-equals-offered.test.ts` stays green.
- [ ] T022 [P] Docs fragment: add a *Categories* section to `CAT/docs/catalog/url-keys-and-redirects.md` (key model, uniqueness, admin API, errors) and note the stricter Global-key uniqueness in `CAT/docs/catalog/category-server-side-writes.md`; English only here, Polish in PR-6.
- [ ] T023 PR-1 verification: `pnpm run build:packages`; `pnpm -r run typecheck`; `pnpm -r run lint`; `pnpm --filter backend run test:unit:fast`; targeted `vitest run` of every test above and of the existing product URL-key tests (`url-key.service.test.ts`, `BT/**/url-key*`) to prove T013 changed nothing; `pnpm --filter '!backend' run test` for `contracts` and `mod-catalog`; `pnpm run check:naming && pnpm run check:language`; `check:module-boundary`; `composer:generate`/`manifests:generate` produce no diff.

## Phase 4: Resolution and emitters — US1, US2 (PR-2)

**Backend**

- [ ] T024 [P] [US1] Add `.changeset/2670-category-url-keys-storefront.md` (`@endora-commerce/mod-catalog`, `@endora-commerce/mod-seo`, `@endora-commerce/mod-megamenu`, `@endora-commerce/cms-components`: minor or patch per change).
- [ ] T025 [US1] Failing `BT/contract/catalog/category-resolve.test.ts`: `GET /api/v1/catalog/categories/resolve/:key` — effective key ⇒ `category` with `globalKey` and `paths` (canonical, one alternate per channel language, `xDefault` on the default language's key); Global key overridden at L ⇒ 308 redirect; Channel key overridden by C×L ⇒ 308; another language's key ⇒ 307 to L's address; inactive category or inactive ancestor ⇒ 404 `CATEGORY_NOT_FOUND`, identical to an unknown key; malformed key ⇒ 404 without a query; unresolved channel ⇒ 404; same answers with `seo` off and with `url_redirects` absent (FR-009); Polish message.
- [ ] T026 [US1] Implement `CAT/src/backend/services/category-url-key-resolution.service.ts` (steps of research R-4 over `category_url_keys (sales_channel_id, key)` and `categories (slug)`, reachability via the ancestor chain) and the route in `CAT/src/backend/routes.public.ts`. T025 green.
- [ ] T027 [US1] Failing `BT/contract/catalog/category-tree-url-keys.test.ts`: `GET /api/v1/catalog/categories` nodes carry `slug` = Global key, `urlKey` = effective key at the request's channel and language, `path` = logical path; product detail `categories[]` the same; `filter[category]=<Global key>` narrows as before and `filter[category]=<a narrower key>` does not (FR-014). Implement in `catalog-query.service.ts` (one extra statement per tree read, research R-14).
- [ ] T028 [P] [US1] Failing `packages/modules/seo/src/backend/services/sitemap-generator.service.test.ts` additions: one category URL per channel language on its effective key under the language prefix; membership filter unchanged; `category.url_keys.updated.v1` marks all sitemaps stale. Implement through `catalogCategoryReadPort.effectiveUrlKeys` and a `ctx.subscribe` in `packages/modules/seo/src/backend/index.ts`.
- [ ] T029 [P] [US1] Failing `packages/modules/megamenu/src/backend/services/category-tree.test.ts` additions: `localizedCategoryLink` and `expandCategoryTree` build `categoryLogicalPath(effective key)` for the menu's channel and language; and a composition test that `category.url_keys.updated.v1`, `category.updated.v1`, `category.created.v1`, `category.deleted.v1` drop the cached menus through `MegamenuInvalidator` (Redis keys gone, storefront tag posted). Implement in `category-tree.ts`, `cross-module-ports.ts`, `megamenu/src/backend/index.ts`.

**Storefront and page-builder components**

- [ ] T030 [US1] Failing `SF/test/catalog/category-resolution.test.ts` (the product `resolution.test.ts` twin): `categoryForKey` returns the id on `category`; 308 on `permanent`, 307 otherwise, query string carried; a path failing the `/c/<one segment>` shape ⇒ `notFound()`; 404 ⇒ `notFound()`; other errors rethrown. Implement `SF/app/(catalog)/c/[slug]/resolution.ts` and `resolveCategoryKey` in `SF/lib/api/catalog.ts` (cached per channel and language under `catalog:categories`).
- [ ] T031 [US1] Failing `SF/test/catalog/category-page-metadata.test.ts`: canonical = `paths.canonical`, alternates = `paths.alternates` + `x-default`; the listing is narrowed by `globalKey`; `basePath`/pagination on the effective key. Rewrite `SF/app/(catalog)/c/[slug]/page.tsx` (remove `findCategory`; node found by id).
- [ ] T032 [P] [US1] Switch emitters to `path`: `SF/app/page.tsx`, `SF/app/not-found.tsx`, `SF/app/(catalog)/p/[slug]/page.tsx` (breadcrumb), `SF/app/sitemap.ts` (`categoryPaths`), `packages/cms-components/src/components/CategoryList.tsx`, `CategoryGrid.tsx`; failing-first assertions in their existing tests (or new ones beside them) that a node with `urlKey ≠ slug` links to `path`.
- [ ] T033 [US1] Failing guard `SF/test/catalog/category-url-emitters.test.ts`: no template literal composing `/c/${…slug…}` under `SF/app`, `SF/components`, `packages/cms-components/src/components`, except `link-href.ts`/`button-link.ts` (stored Global-key links, research R-6). Green after T032.
- [ ] T034 [P] [US2] Storefront acceptance test `SF/test/catalog/category-two-akcesoria.test.ts` (mocked API): two categories with different keys after the upgrade are both reachable; the tree no longer decides which one a key shows.
- [ ] T035 [P] [US1] Off-state tests: `BT/integration/catalog/category-url-keys-off-state.test.ts` — `seo` off ⇒ resolve 307/308 unchanged; `megamenu` off ⇒ a key write succeeds and no menu revalidation is posted; `search` off ⇒ `filter[category]` by Global key still narrows.
- [ ] T036 [P] [US1] Perf bench `BT/perf/catalog/category-url-key-resolve.bench.ts`: 20 000 categories × 5 channels × 4 languages; resolve p95 < 20 ms; tree payload growth ≤ 15 % (SC-003).
- [ ] T037 [US1] Acceptance `BT/integration/catalog/category-url-keys-emitters.test.ts` over the SC-001/SC-002 fixture: before/after upgrade the category URLs of the tree, the menu and the backend sitemap show the same categories; with narrower keys 100 % of URLs use the effective key.
- [ ] T038 PR-2 verification: as T023, plus `pnpm --filter storefront run test`, `pnpm --filter @endora-commerce/cms-components run test`, `check:storefront-indexability`, `pnpm --filter storefront run build`; grep `BT/**` and `SF/test/**` for `findCategory` (removed).

## Phase 5: Admin section — US4 (PR-3)

- [ ] T039 [P] [US4] Add `.changeset/2670-category-url-keys-admin.md` (`@endora-commerce/mod-catalog`: minor).
- [ ] T040 [US4] Failing `CAT/src/admin/components/CategoryUrlKeysSection.test.tsx`: collapsed by default with a count of own keys; opened, one row per channel (Channel key) and per channel language (C×L key) with `ScopedField` inherit state, effective path and source badge; "No longer applies" rows removable; edits staged into the panel's draft (no save of its own); a 409 maps `conflicts[]` to the cells, naming the holder; read-only without `catalog:write`; keyboard and screen-reader labels (axe clean, the saved-views precedent); Polish labels.
- [ ] T041 [US4] Implement `CAT/src/admin/components/CategoryUrlKeysSection.tsx` and mount it in `CAT/src/admin/pages/CategoriesTree.tsx`' edit panel (relabel the slug field "URL key"; the panel's dirty count includes key edits; the one save sends `channelUrlKeys` with the `PATCH`; create sends them with the `POST`); strings in `CAT/i18n/{en,pl}.json`. T040 green.
- [ ] T042 [P] [US4] Ask `endora-commerce-designer` for a UX audit of the section against `.claude/skills/ux-laws/SKILL.md` (states: loading, empty, error, read-only, conflict) and fold its findings in before merge.
- [ ] T043 PR-3 verification: `pnpm --filter admin run typecheck`, `lint`, the admin tests of `mod-catalog`, `check:language`, the i18n ledger check (no hard-coded literal).

## Phase 6: Categories file — US5 (PR-4)

- [ ] T044 [P] [US5] Add `.changeset/2670-category-url-keys-csv.md` (`@endora-commerce/mod-import-export`, `@endora-commerce/mod-catalog`: minor).
- [ ] T045 [US5] Failing `IE/src/backend/services/adapters/categories.adapter.test.ts` additions: export header gains `urlKey@<code>` and `urlKey@<code>/<lang>` in the documented order with own keys only; import parses them with the products grammar; unknown channel / language not offered / duplicate column / `slug`+`urlKey` together ⇒ file error; `INHERIT`, empty, `NULL` cells per `contracts/csv-format.md`; `urlKey` alone is the Global column [OQ-3]; rows carry `id` when present [OQ-3].
- [ ] T046 [US5] Failing `BT/integration/import_export/categories-url-keys.test.ts`: a taken scoped key ⇒ `fieldErrors` entry, rest applied, `imported` > 0; a row with `id` and a new `slug` renames the Global key [OQ-3]; a taken Global key on create ⇒ row error, nothing applied; > 1 000 new keys ⇒ `limit_reached`; one `catalog.categories.import` audit entry with key counts; `category.url_keys.updated.v1` once per touched category; round trip cell-identical (SC-006, 5 000 rows < 30 s).
- [ ] T047 [US5] Implement the adapter in `IE/src/backend/services/adapters/categories.adapter.ts` (reuse the grammar helpers of `products-csv-grammar.ts` — export them if needed) and the import side in `CAT/src/backend/services/catalog-bulk-import.service.ts` (id identity, keys through the writer in integration mode inside the one Command). T045, T046 green.
- [ ] T048 [P] [US5] Docs fragment in `IE/docs/import_export.md` (the categories file's new columns and identity rule), English.
- [ ] T049 PR-4 verification: as T023 for `mod-import-export` and `mod-catalog`.

## Phase 7: Former keys through spec 213 — US6 (PR-5)

Spec 213 (at `f7982b61`) **observes** address changes; 214 emits no move event. Precondition: spec
213's catalog address sources (213 PR-2, T041/T084/T090) and automatic redirects (213 PR-7) on
`master`, with the edits of `contracts/ports-and-events.md` §7. If 213 landed its category source
against Global keys only, this phase switches it to 214's functions; if 214 PR-1 landed first, 213
builds on them and this phase only verifies.

- [ ] T050 [P] [US6] Add `.changeset/2670-category-url-keys-redirects.md` (`@endora-commerce/mod-catalog`: patch; `storefront`: none — not published).
- [ ] T051 [US6] Failing additions to `CAT/src/backend/services/url-address-sources.test.ts` (213's file): the `category` source lists `category.updated.v1` **and** `category.url_keys.updated.v1` (plus `category.created.v1`, `category.deleted.v1`) in `changeEvents`; `tracksMoves: true`; `compileAddresses` = `categoryStorefrontPaths` with `visibility: 'public'`, inactive ⇒ absent; `classifyPaths` = `classifyCategoryPaths` (`live`, never `former`); `addressesOf`/`listAddresses` one `TrackedAddress` per (category, channel, language) with the effective path; `formerAddresses` empty; `resolveKeys` accepts a bare Global key and the slug path [OQ-2, OQ-4].
- [ ] T052 [US6] Wire the `category` source in `CAT/src/backend/services/url-address-sources.ts` to the three functions of T015; JSDoc: "spec 214 chose spec 213's observed rules over reserved former keys (214 research R-5); `tracksMoves: true`". T051 green.
- [ ] T053 [US6] Failing `SF/test/catalog/category-not-found-order.test.ts`: in `SF/app/(catalog)/c/[slug]/page.tsx` `notFoundOrRedirect` is reached **only** after the category resolve answered 404 — never for a served key, a 308 or a 307; then make it so (213's T052a replaced `notFound()`; this asserts the order).
- [ ] T054 [US6] Failing then green `BT/integration/url_redirects/category-url-key-moves.test.ts` (with `url_redirects` installed): a Channel × language key change ⇒ an automatic rule from `/en/c/drills` (en) to the category within 60 s, driven by `category.url_keys.updated.v1` alone (no `category.updated.v1` emitted); the same with the event dropped ⇒ rule after the next periodic reconcile; a Global key overridden at en by a new C×L key ⇒ `/en/c/<global>` is classified live, so no automatic rule fires and 214's own 308 answers; `a → b → c` ⇒ two rules, both to the category, each one hop; a former key taken by another category ⇒ that category served; `url_redirects` off during a change ⇒ no rule, none after re-enable (baseline), former key 404 unless still current (SC-007, 213 Story 4 scenario 6) [OQ-4].
- [ ] T055 PR-5 verification: as T023, plus the `url_redirects` integration suite's category cases and the storefront suite.

## Phase 8: Documentation and upgrade note (PR-6)

- [ ] T056 [P] Complete `CAT/docs/catalog/url-keys-and-redirects.md` (rename the page's scope to products **and categories**: key model, uniqueness, resolution and its 307/308, the admin section, the file columns, the port, how a former key is kept through URL redirects and what happens with it off), `CAT/docs/catalog.md` (one paragraph + link), `CAT/docs/catalog/category-server-side-writes.md` (`setUrlKeys`, integration mode).
- [ ] T057 [P] Polish: update the matching cache entries and materialised files under `docs/i18n/pl/` for every page touched in T022, T048, T056; run `pnpm --filter backend run check:docs-translations`.
- [ ] T058 Upgrade note in `docs/docs/upgrading-an-instance/0.116.0.md` (or the page of the release then open) + Polish copy: **Data** (new table; duplicate live slugs renamed — the rule, and the read-only query to list them before upgrading: `select slug, count(*) from categories where deleted_at is null group by slug having count(*) > 1`) [OQ-1]; **Operators** (per-channel/language keys, where to edit them; a key change leaves a redirect only while URL redirects is on [OQ-4]); **API clients and integrations** (Global key now unique among all live categories — `409 CATEGORY_SLUG_TAKEN` where per-parent duplicates used to be accepted; new fields `urlKey`, `path`; new endpoints and codes; `slug` unchanged); **Storefronts** (adopt `GET …/categories/resolve/:key`, render by id, emit `path`; an unchanged custom storefront keeps working on Global keys, with one 308 where a narrower key exists); **Module authors** (`effectiveUrlKeys`, `setUrlKeys`, `category.url_keys.updated.v1`).
- [ ] T059 [P] Run `quickstart.md` end to end on a local stack; fix every divergence in docs or code.
- [ ] T060 Final checks: `pnpm run build:packages`; `pnpm -r run typecheck`; `pnpm -r run lint`; `pnpm --filter backend run test:unit:fast`; `pnpm --filter '!backend' run test`; targeted contract/integration suites of `catalog`, `import_export`, `seo`, `megamenu`, `url_redirects`; `pnpm run check:naming && pnpm run check:language`; `check:module-docs`; grep `BT/**` for every removed or renamed path (`findCategory`, `categories_parent_slug_unique`); generators produce no diff; `pnpm changeset:status` lists the expected packages.

---

## Dependencies

- Phase 1 → 2 → 3 (PR-1). PR-2 (Phase 4) needs PR-1 and ships in the same release.
- PR-3 (Phase 5) and PR-4 (Phase 6) need PR-1; independent of each other and of PR-2.
- PR-5 (Phase 7) needs PR-1, PR-2 and spec 213 PR-2 (sources); its T054 needs spec 213 PR-7.
- PR-6 last; earlier PRs carry their English fragments.

Story completion: US2 + US3 after PR-1; US1 after PR-2; US4 after PR-3; US5 after PR-4; US6 after PR-5.

## Parallel opportunities

- Phase 2: T003/T005 in parallel; T009 and T015 beside T011.
- Phase 3: T018, T020, T021, T022 in parallel after T017.
- Phase 4: T028, T029, T032, T034, T035, T036 in parallel after T026/T027.
- After PR-1: PR-2, PR-3 and PR-4 by different people at once.

## Implementation strategy

MVP = PR-1 + PR-2: unique, per-channel and per-language category addresses served and emitted
everywhere, with the upgrade changing no reachable address (US1, US2, US3). PR-3 makes it usable
for operators, PR-4 for migrations, PR-5 closes the former-address gap with spec 213, which observes category addresses through the
functions PR-1 builds.

## Traceability

| FR | Tasks |
| --- | --- |
| FR-001 – FR-004 | T003, T007, T011, T012, T014 |
| FR-005 | T011, T017 |
| FR-006 | T011 (no cross-entity check) |
| FR-007 – FR-010 | T025, T026, T030, T035, T036 |
| FR-011 | T027, T028, T029, T031, T032, T033, T037 |
| FR-012 – FR-014 | T005, T027 |
| FR-015 – FR-018 | T011, T016, T017, T021, T028, T029 |
| FR-019 | T015, T017, T051, T052, T053, T054 |
| FR-020 – FR-023 | T018, T019, T040, T041, T042 |
| FR-024 – FR-025 | T020, T045, T046, T047 |
| FR-026 – FR-027 | T007, T008, T037 |
| FR-028 | T022, T048, T056, T057, T058 |

## Owner-question index

| Question | Tasks |
| --- | --- |
| OQ-1 — duplicate slugs renamed `<parent>-<slug>`, the shown one keeps it | T007, T008, T058 |
| OQ-2 — keys on every channel, no membership | T011, T015, T018, T020, T051 (and spec 213's category source, `ports-and-events.md` §7 item 2) |
| OQ-3 — file rows matched by `id`; `urlKey` alias of `slug` | T045, T046, T047 |
| OQ-4 — former keys through spec 213's observed rules, no reservation | T051, T052, T054, T058 |
