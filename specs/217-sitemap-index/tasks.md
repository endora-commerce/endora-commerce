---
description: "Task list for feature 217 — sitemap index per channel, split by type"
---

# Tasks: Sitemap index per sales channel, split by type, without the 5 000-product cap

**Input**: `specs/217-sitemap-index/` — `spec.md`, `plan.md`, `research.md` (R-1 – R-17),
`data-model.md`, `contracts/` (`sitemap-sources.md`, `storefront-sitemap-api.md`, `admin-api.md`),
`quickstart.md`. **Measured against**: `origin/master` `38f7e4541a`.

**Tests**: required — Constitution III (TDD, NN). Every implementation task is preceded by the test
task that proves it, and that test must be seen **failing** first. Each PR ends with its own
verification task.

**Owner rulings**: OQ-1 – OQ-8 were ruled on 2026-12-17 (spec.md § *Owner rulings*, made on the
owner's behalf; breaking changes accepted now, while adoption is low). **No task is blocked on them.**
A task that implements a ruling keeps its `[OQ-n]` tag for traceability, and the index at the end
lists them. The same rulings added FR-028 (central filters), FR-033 (a `lastmod` source per type),
FR-073 / FR-074 (off-state warnings) and FR-081 / FR-082 (declared registry), traced below.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 discovery, US2 qualification, US3 freshness, US4 alternates
  and images, US5 admin, US6 robots and migration, US7 off-state)
- Paths: `CON/` = `packages/contracts/src/`, `SEO/` = `packages/modules/seo/`, `CAT/` =
  `packages/modules/catalog/`, `CMS/` = `packages/modules/cms/`, `BLOG/` = `packages/modules/blog/`,
  `SF/` = `storefront/`, `BT/` = `backend/test/`

## Shipping: phases → pull requests

| PR | Phases | Ships | Depends on |
| --- | --- | --- | --- |
| **PR-1** backend core | 1, 2, 3 | contracts; `seo` registry, tables, migration, renderer, full build, worker, public + legacy routes, crawler-files `sitemapUrl`; `catalog` + `cms` sources; old generator removed | — |
| **PR-2** freshness | 4 | dirty marks, part re-render, channel-wide triggers, 500k benchmark | PR-1 |
| **PR-3** blog | 5 | `blog.content_changed.v1`, blog source | PR-1 |
| **PR-4** storefront | 6 | `/sitemap.xml` + file routes, rewrite, pages file, robots/llms, `app/sitemap.ts` removed, indexability check | PR-1; PR-3 for the blog index |
| **PR-5** admin | 7 | card with files, states, async rebuild, i18n, palette keywords | PR-1 |
| **PR-6** docs and release | 8 | seo page EN + PL, owner pages, upgrade note | all |

**Release gate**: PR-1 changes what `GET /api/v1/catalog/sitemap.xml` answers and PR-4 switches the
storefront; both must be in the same release, with the PR-6 upgrade note. Each PR carries its own
changeset and its own docs fragment (English); PR-6 completes and translates them.

**Coordination**: `specs/213-url-redirects/` PR-4 (T058 – T062) and `specs/214-category-url-keys/`
T028 edit `SEO/src/backend/services/sitemap-generator.service.ts` and `SF/app/sitemap.ts`, which this
feature removes. Whichever lands second ports the other's change (T014, T019, T055).

**213 T060 / T062 are voided by PR-4** (research R-18). Both adapt `SF/app/sitemap.ts` so the
storefront's own walker drops public-redirect sources; PR-4 deletes that file. When PR-4 is
implemented (T055a): **if 213's T060/T062 have landed**, their behaviour — redirect sources excluded,
public rules only, a lazy rule's live source kept — is carried by the central filter (T019, T019a) and
the file is deleted with its test; **if they have not landed**, they are dropped and never written.
This feature does not edit 213's files; the PR description tells 213 which case applied.

---

## Phase 1: Setup (PR-1)

- [ ] T001 Inventory every reference to the sitemap that this feature moves or deletes — `grep -rln -i sitemap backend/test packages/modules/*/src storefront` — and record the list in the PR description: at least `BT/contract/seo/sitemap.test.ts`, `BT/contract/seo/sitemap-scoped.test.ts`, `BT/helpers/test-server.ts` (`sitemapOptions`), `BT/helpers/off-state.ts`, `BT/unit/seo/cross-module-ports.test.ts`, `BT/unit/harness/harness-module-residue.ts`, `BT/contract/catalog/scoped-availability-all-consumers.test.ts`, `BT/integration/catalog/category-activation.test.ts`, `BT/integration/cms/off-state.test.ts`, `BT/integration/seo/off-state.test.ts`, `BT/contract/http/unauthenticated-routes.ledger.ts`, `BT/unit/scripts/check-storefront-indexability.test.ts` (AGENTS.md trap: contract and integration trees are not in `test:unit:fast`).
- [ ] T002 [P] Add the changeset `.changeset/2667-sitemap-index-core.md` — `@endora-commerce/contracts` minor (`seo-sitemap.ts`, `sitemapUrl`, admin status members), `@endora-commerce/mod-seo` minor with a **Breaking for custom storefronts** paragraph giving the old and new meaning of `GET /api/v1/catalog/sitemap.xml` and the file route to proxy `[OQ-2]`, `@endora-commerce/mod-catalog` and `@endora-commerce/mod-cms` minor (sources).

## Phase 2: Foundational — contracts, renderer, registry, storage (PR-1)

- [ ] T003 [P] Failing `CON/seo-sitemap.test.ts`: `SITEMAP_TYPE_RE` / `SITEMAP_FILE_NAME_RE` accept `sitemap-products-12.xml`, `sitemap-pages.xml` and refuse `sitemap-Products-1.xml`, `sitemap-products-0.xml`, `sitemap-pro_ducts-1.xml`, `../x.xml`; `sitemapManifestSchema` accepts the three states and refuses `urlCount` > 50 000; `renderSitemapIndex` escapes `&` and `<`, omits `lastmod` when absent, emits the namespace exactly as `contracts/storefront-sitemap-api.md` §6; `createSitemapChangeRelay()` — `notify` before `connect` is a no-op, after it reaches the connected function, a second `connect` replaces nothing (refused); the module exports **no** list of sitemap types and **no** list of event names (FR-081).
- [ ] T004 Implement `CON/seo-sitemap.ts` (types of `contracts/sitemap-sources.md` §1, schemas §1–§2, `renderSitemapIndex`) and export it from the package index; extend `CON/seo.ts` with `sitemapUrl` on `storefrontCrawlerFilesSchema` and the admin status members of `contracts/admin-api.md` §1, with a failing addition to `CON/seo.test.ts` first. T003 green.
- [ ] T005 [P] [US1] [US4] Failing `SEO/src/backend/services/sitemap-renderer.test.ts`: a urlset with alternates only for entities with ≥ 2 entries, `x-default` only when given, an entity's language entries adjacent in one file `[OQ-1]`; the `image:` namespace declared exactly when an entry carries an image (decided from the entries, not the type name), an image value that is not an absolute `http(s)` URL dropped and logged, never completed `[OQ-4]`; no `changefreq`/`priority` `[OQ-5]`; `lastmod` = the entry's `lastModified` exactly, omitted when `null`, and the renderer reads no clock `[OQ-5]`; percent-encoding then XML escaping of paths with non-ASCII and `&`; refuses (throws) above 50 000 URLs or 52 428 800 bytes; reports `urlCount`, `byteSize`, SHA-256.
- [ ] T006 [US1] Implement `SEO/src/backend/services/sitemap-renderer.ts`. T005 green.
- [ ] T007 [P] [US3] Failing `SEO/src/backend/services/sitemap-source-registry.test.ts` (FR-081): register/enumerate; a source whose contributor is not effectively present is not enumerated; duplicate type, `pages` or a malformed type is refused and logged without throwing; `connect` is called exactly once per accepted source with a `notify` bound to that source's type; the contributor module ids the activation trigger reacts to are derived from the registered sources. **A new contributed source appears without edits to `seo`**: a fixture contributor (test-only module `sitemap_fixture`, type `widgets`, defined in the test file) registers a source; the next full build writes `sitemap-widgets-1.xml`, the manifest names it, its `notify` marks it dirty and the dirty render re-renders it, and switching the fixture contributor off withholds it — with no `seo` file naming `widgets`.
- [ ] T007a [P] Failing structural test `BT/unit/seo/sitemap-no-type-list.test.ts` (backend-level, since it reads `seo`, the contracts and the storefront) (FR-081): none of `SEO/src/backend/services/sitemap-*.ts`, `SEO/src/backend/workers/sitemap-worker.ts`, `CON/seo-sitemap.ts`, `SF/lib/seo/sitemap-proxy.ts` and the sitemap route handlers in `SEO/src/backend/routes.ts` contains a built-in type code (`'products'`, `'categories'`, `'cms'`, `'blog'`) as a string literal, a contributor module's event name, or an import from a contributor package; the admin card's label map (`SEO/src/admin/lib/labels.ts`) is the one allowed site, and the test names it. Green with T008 and every later implementation task; re-run in T031, T042, T060, T066.
- [ ] T008 Implement `SEO/src/backend/services/sitemap-source-registry.ts` and register it as the contribution registry `seoSitemapSourceRegistry` in `SEO/src/backend/index.ts` (`specs/conventions/module-composition.md` items 4a/4b). T007 green.
- [ ] T009 [P] Failing `BT/integration/seo/sitemap-index-migration.test.ts`: after migrating, `sitemap_channel_state` and `sitemap_file` exist with the columns, `CHECK`s and indexes of `data-model.md`, `sitemap_cache` is gone; `down` restores an empty `sitemap_cache`.
- [ ] T010 Scaffold the migration with `pnpm --filter backend run migration:new` in `SEO/src/migrations/` (no number chosen by hand — `specs/conventions/module-migrations.md`), write it, add `SEO/src/backend/entities/sitemap-channel-state.entity.ts` and `sitemap-file.entity.ts` (`@GlobalEntity()`, `payload` lazy), replace `SitemapCache` in the `entities` array, run `pnpm --filter backend run composer:generate`, commit the regenerated registries. T009 green.

## Phase 3: US1 + US2 — sources, full build, serving (PR-1)

- [ ] T011 [P] [US2] [US4] Failing `CAT/src/backend/services/sitemap-sources.products.test.ts`: `list` answers exactly the anonymous-visible products of the channel per language (member, not archived/deleted, on in the language, inside the window, anonymous audience — the `SitemapGeneratorService` predicate it replaces), in id order between `after`/`before`, paths through `productPath` on the effective key, `xDefaultPath` matching the product page's alternates; `lastModified` per language = max of `products.updated_at`, the channel scope row, the (channel, language) scope row and the effective URL-key row — each moved alone in the fixture moves it, and nothing else does `[OQ-5]`; `images` = the **main** image only, as an **absolute** URL built by the same builder as the product page's social preview, absent when the product has no main image or the image is not publicly reachable, never a second gallery image `[OQ-4]`; uses `entityIdsInChannelSubquery` (no offset paging, no whole-channel id set). Record in the PR any write that changes the product page without moving one of those columns (a timestamp gap to fix in `catalog`, never covered with "now").
- [ ] T012 [US2] Implement the products source in `CAT/src/backend/services/sitemap-sources.ts`, push it from a contribution-only boot hook in `CAT/src/backend/index.ts`, and declare `contributes-to` `seoSitemapSourceRegistry` in `CAT/src/manifest.ts`. Build the source around `createSitemapChangeRelay()`; move `SITEMAP_PRODUCT_FIELDS` from `SEO/src/backend/services/sitemap-staleness.ts` into `CAT/src/backend/services/sitemap-sources.ts` as the products source's private field filter (its subscriptions use it in PR-2, T033b). T011 green.
- [ ] T013 [P] [US2] Failing `CAT/src/backend/services/sitemap-sources.categories.test.ts` `[OQ-6]`: listed iff member of the channel **and** reachable (live, active, every ancestor active); effective `/c/<key>` per channel language under the prefix; `x-default` as the category page declares; a recorded legacy spelling is never listed (spec 214 OQ-5 (4)); a non-member reachable category is not listed; `lastModified` = `categories.updated_at` (and, once 214 lands, the key rows' if a key write does not touch the category) `[OQ-5]`.
- [ ] T014 [US2] Implement the categories source over `CAT/src/backend/services/category-storefront-paths.ts` (`listCategoryStorefrontPaths`, spec 214 §4). If neither spec 213 PR-2 nor spec 214 PR-1 has landed, create that file with 214 §4's signatures answering `/c/<slug>`; if spec 214's T028 has landed in `sitemap-generator.service.ts`, carry its effective-key behaviour here. T013 green.
- [ ] T015 [P] [US2] Failing `CMS/src/backend/services/cms-sitemap-source.test.ts`: published + active + member pages; one entry per language the page has content in that the channel serves, at its **full** localized path (R19D — a child page under its parent); the page named by `homepage_cms_page_slug` is omitted; `lastModified` = max of `updated_at` and `published_at` when ≤ now — an edit after publication moves it, a future `published_at` does not `[OQ-5]`.
- [ ] T016 [US2] Implement `CMS/src/backend/services/cms-sitemap-source.ts`, contribute it from `CMS/src/backend/index.ts`, declare `contributes-to` in `CMS/src/manifest.ts`. T015 green.
- [ ] T017 [P] [US1] [US2] Failing `SEO/src/backend/services/sitemap-build.service.test.ts`: a full build writes generation N+1 in parts of ≤ 10 000 `<url>` from every present source, flips `served_generation` only after every part is written and deletes generation N; a failure leaves N served and records `failed` + `last_error`; a type with nothing is absent; a closed channel or one whose effective `seo.default_robots` starts `NOINDEX` writes no file and is `none` `[OQ-7]`; a duplicate `loc` is written once; no per-language split `[OQ-1]`; URLs stamped with `StorefrontAddressService`'s origin; the advisory lock prevents two concurrent builds of one channel; with a frozen clock no entry carries the build time unless the fixture's data does, and a second build over unchanged data changes no entry `lastmod` and no file's `content_changed_at` `[OQ-5]`; files ordered by type code then part (no list decides the order).
- [ ] T018 [US1] Implement `SEO/src/backend/services/sitemap-build.service.ts` (streaming per part, R-12). T017 green.
- [ ] T019 [US2] Redirect filter step (spec 213 R-11, ruling R2). **If 213's `urlRedirectMapPort` contract exists**: failing `SEO/src/backend/services/sitemap-redirect-filter.test.ts` (213 T058's cases moved onto the pipeline: public "always", pattern and prefix rules omit live URLs per language; a lazy rule's source over a live page stays listed; module absent ⇒ nothing omitted; port resolved only after `effectiveState.isPresent('url_redirects')`, never in a `catch`), then implement through `lazyPort<UrlRedirectMapPort>(ctx, 'urlRedirectMapPort')` with one `redirectSources` call per part and add the `degrades-without` entry to `SEO/src/manifest.ts`. **Otherwise**: implement the step as an empty filter list with a test that it is applied per part, and note in the PR that 213 T061 targets `sitemap-build.service.ts` instead of the removed generator.
- [ ] T019a [P] [US2] Failing `SEO/src/backend/services/sitemap-central-filters.test.ts` (FR-028, owner ruling 2026-12-17): the URL-source filters of `specs/213-url-redirects/` are applied **by the pipeline to every source**, not per source — with two registered sources (the catalog products source and the T007 fixture `widgets` source, neither of which filters anything), a public "always" rule over one live address of each omits both; a lazy rule's source over a live page of each stays listed (213 ruling R2: public rules only); `redirectSources` is called once per part for every type with every entry of the part; the channel gate, the indexability step and de-duplication likewise run for the fixture type; an alternate is never written towards an omitted address; `sitemap-build.service.ts` has no branch on a type code (T007a). Green with T019 (or, without 213's contract, with T019's empty filter list plus a stub port injected by the test).
- [ ] T020 [P] [US2] Failing test + implementation of the indexability step (FR-026) in `SEO/src/backend/services/sitemap-build.service.ts`: an internal `SitemapIndexability` answering "listed" for every candidate, called in batches per part, so #2689 replaces one implementation.
- [ ] T021 [P] [US3] Failing `SEO/src/backend/workers/sitemap-worker.test.ts`: `build-channel` jobs de-duplicated by `build:<channelId>`; the `reconcile` Job Scheduler every 6 h enqueues every active channel; the processor's work gate leaves a job waiting while `seo` is off; built only when the host says this process runs workers and offers `moduleQueueRedis`.
- [ ] T022 [US3] Implement `SEO/src/backend/workers/sitemap-worker.ts` on the `quote_requests` `rfq-notification-delivery-worker.ts` pattern and wire it in `SEO/src/backend/index.ts` through `ctx.worker` inside `ctx.routes`; boot (worker role) enqueues a build for every active channel with no served generation. T021 green.
- [ ] T023 [P] [US1] [US6] Failing `BT/contract/seo/sitemap-index.contract.test.ts` (replaces `sitemap.test.ts` and `sitemap-scoped.test.ts`, keeping their channel-scoping cases): `GET /api/v1/storefront/seo/sitemap` states `ready`/`pending`/`none` with reasons; `GET …/sitemap/files/:name` answers the payload with `ETag`, `304` on `If-None-Match`, `404` for an unknown or malformed name; `GET /api/v1/catalog/sitemap.xml` answers a `<sitemapindex>` of the same files `[OQ-2]`, `503` + `Retry-After` when pending with a queue, inline build without one; two channels see only their own files.
- [ ] T024 [US1] Implement the public routes in `SEO/src/backend/routes.ts` and `SEO/src/backend/services/sitemap-serve.service.ts`; add the two new routes to `BT/contract/http/unauthenticated-routes.ledger.ts`. T023 green.
- [ ] T025 [P] [US6] Failing addition to `BT/contract/seo/crawler-files.contract.test.ts`: `sitemapUrl` is `<origin>/sitemap.xml` for an open indexable channel and `null` for a closed or `NOINDEX` channel `[OQ-7]`; then implement in `SEO/src/backend/routes.ts`.
- [ ] T026 Remove `SEO/src/backend/services/sitemap-generator.service.ts`, `sitemap-staleness.ts` (+ test), `entities/sitemap-cache.entity.ts`, the old subscriptions and the `seoSitemapService` registration; keep `sitemapOptions` as the harness's contribution point (`baseUrl`, and a `queue: false` switch replacing `staleAfterMs`); update every file T001 listed. Re-run `grep -rn "sitemap-generator\|SitemapCache\|markAllStale" backend packages storefront` to empty.
- [ ] T027 [P] [US7] Failing addition to `BT/integration/seo/off-state.test.ts` `[OQ-3]`: with `seo` off every new public and admin sitemap route answers `503 MODULE_DISABLED`, no sitemap job runs, rows are kept; switched on, the served generation answers again and a build is queued.
- [ ] T028 [P] [US2] Failing acceptance `BT/integration/seo/sitemap-qualification.test.ts` over the US2 fixture (restricted product, out-of-window, archived, off in one language, inactive category, category under an inactive parent, non-member category, unpublished and inactive CMS pages, home page) — SC-005: none of the excluded addresses is listed, each returns when its reason is removed and the channel is rebuilt; every listed URL answers `200` through the storefront resolve endpoints for an anonymous request. Green after T012 – T020.
- [ ] T029 Run `pnpm --filter backend run composer:generate`, `pnpm --filter backend run manifests:generate`, `pnpm install --lockfile-only`, `pnpm --filter backend run check:port-dependencies`; commit every generated artefact.
- [ ] T030 [P] Docs fragment (English): replace *Sitemap*, *Anonymous-only filtering* and the *Sitemap index* / *Scheduled regenerate* extension points in `SEO/docs/seo.md` with the index, files, qualification and generation sections for what PR-1 ships.
- [ ] T031 PR-1 verification: `pnpm -r run typecheck`, `pnpm -r run lint`, targeted `pnpm --filter backend exec vitest run` over every test above and T001's list, `pnpm --filter '!backend' run test` for `contracts`, `mod-seo`, `mod-catalog`, `mod-cms`; `pnpm run check:naming && pnpm run check:language`.

## Phase 4: US3 — incremental freshness and the benchmark (PR-2)

- [ ] T032 [P] [US3] Failing `SEO/src/backend/services/sitemap-dirty.test.ts`: the `notify` the registry binds to a source writes its marks to `seo:sitemap:dirty:<channelId>:<type>` (ids, or `*` for `entityIds: null`) and `seo:sitemap:dirty-channels` (every active channel for `salesChannelIds: null`); a `render-dirty` job is enqueued with a 30 s delay and id `dirty:<channelId>`; with `seo` not effectively present it writes nothing; a Redis or queue failure is logged and never thrown into the caller.
- [ ] T033 [US3] Implement `SEO/src/backend/services/sitemap-dirty.ts` and bind it in the registry (T008). `seo` subscribes to **no** contributor event. T032 green.
- [ ] T033a [P] [US3] Failing `CAT/src/backend/services/sitemap-sources.changes.test.ts` and `CMS/src/backend/services/cms-sitemap-source.changes.test.ts` (FR-041, FR-081): the contributor's own subscriptions call its source's `notify` — `product.{created,updated,archived,deleted}.v1` → those ids on every channel, `product.updated.v1` only when its changed fields meet the products source's field filter; `category.{created,updated,deleted}.v1` and `category.url_keys.updated.v1` → that id (activation or parent change → whole type); `sales_channels.membership_changed` → that channel and id, only for the contributor's own entity type; `cms.content_changed.v1` with `kind: 'page'` → whole type; before `connect`, nothing is called and nothing throws.
- [ ] T033b [US3] Register those subscriptions with `ctx.subscribe` in `CAT/src/backend/index.ts` and `CMS/src/backend/index.ts` (each module's own seam, `check:subscribe-seam`). T033a green.
- [ ] T034 [P] [US3] Failing `SEO/src/backend/services/sitemap-build.service.test.ts` additions: `render-dirty` drains with `SPOP` in batches, maps ids to parts by `first_key`, re-renders only those parts (`*` ⇒ every part of the type); identical bytes ⇒ no write and `content_changed_at` unchanged; a part above 20 000 URLs or a type averaging below 2 500 enqueues `build-channel`; ids added while running are not lost.
- [ ] T035 [US3] Implement the `render-dirty` processor. T034 green.
- [ ] T036 [P] [US3] [US7] Failing `SEO/src/backend/services/sitemap-channel-triggers.test.ts`: `sales_channels.identity_changed`, `sales_channels.lifecycle_changed`, `settings.value_changed` for `sales_channels.storefront_url` and `seo.default_robots` `[OQ-7]`, `module.activation.changed` for `url_redirects` or for any module that has registered a source (the T007 fixture contributor included — derived from the registry, not listed), and 213's `url_redirects.rules.changed.v1` / `url_redirects.map.compiled.v1` each enqueue `build-channel` for the affected channels (all when the payload names none). Verify each payload shape against its emitter before writing the assertion.
- [ ] T037 [US3] Implement the triggers in `SEO/src/backend/index.ts`. T036 green.
- [ ] T038 [P] [US3] Failing acceptance `BT/integration/seo/sitemap-freshness.test.ts` (US3 1 – 5): a URL-key change is reflected after the dirty job with only that part's `lastmod` moved; the index and files are served during a running build; a never-built channel answers `pending` and queues a build; `lastmod` equals the entity's modification time; the reconcile repairs a deliberately dropped mark.
- [ ] T039 [US1] [US3] Benchmark `BT/perf/seo/sitemap-500k.test.ts`, modelled on `BT/perf/product_feeds/generation-100k.test.ts`: seed 500 000 products in 3 languages on one channel by SQL; assert SC-001 (every product × language listed once; no file over 50 000 URLs / 50 MB), SC-002 (full build ≤ 10 min, peak RSS growth ≤ 256 MB), SC-003 (one change visible ≤ 2 min, ≤ 1 part re-rendered), SC-004 (index p95 < 100 ms, 10 000-URL file p95 < 500 ms, measured while a build runs). Record the measurements in the PR; it gates the PR's merge.
- [ ] T040 [P] [US7] Failing addition to `BT/integration/seo/off-state.test.ts`: `url_redirects` switched off ⇒ the channel is rebuilt and formerly omitted addresses are listed (213: "as before this feature"); `seo` off ⇒ events mark nothing and no job is processed.
- [ ] T041 [P] Changeset `.changeset/2667-sitemap-incremental.md` (`@endora-commerce/mod-seo`, `@endora-commerce/mod-catalog` patch); docs fragment for freshness bounds in `SEO/docs/seo.md`.
- [ ] T042 PR-2 verification (as T031, plus the T039 run with `TEST_DATABASE_URL`).

## Phase 5: Blog source (PR-3)

- [ ] T043 [P] [US3] Failing `BLOG/src/backend/services/blog-content-events.test.ts`: every write that invalidates the blog storefront cache (post create/update/publish/unpublish/delete, category writes, channel assignment, URL prefix change) emits `blog.content_changed.v1` `{ eventId, occurredAt, salesChannelIds }` after commit; nothing on a failed write.
- [ ] T044 [US3] Implement the emission at those call sites in `BLOG/src/backend/services/`; declare the event in `CON/blog.ts`; list it as internal in the webhook offered-events test. T043 green.
- [ ] T044a [P] [US3] Failing `BLOG/src/backend/services/blog-sitemap-source.changes.test.ts`: `blog`'s own subscription to `blog.content_changed.v1` calls its source's `notify` with `{ salesChannelIds, entityIds: null }`; nothing before `connect`. Implement it with `ctx.subscribe` in `BLOG/src/backend/index.ts` within T046.
- [ ] T045 [P] [US2] Failing `BLOG/src/backend/services/blog-sitemap-source.test.ts` `[OQ-8]`: with blog routing on the channel, lists the blog index, every blog category and every published post of the channel per language under the channel's prefix (`blogPath`), with alternates; never tag pages or `?page=N` `[OQ-8]`; nothing for a channel without blog routing; `lastModified` per `contracts/sitemap-sources.md` §2 — post: max of `updated_at` and `published_at` when ≤ now; category: `updated_at`; index: the newest listed post's, absent when none `[OQ-5]`.
- [ ] T046 [US2] Implement `BLOG/src/backend/services/blog-sitemap-source.ts` around `createSitemapChangeRelay()`, contribute it from `BLOG/src/backend/index.ts` with the T044a subscription, declare `contributes-to` in `BLOG/src/manifest.ts`. T045, T044a green.
- [ ] T047 [P] [US7] Failing `BT/integration/seo/sitemap-contributor-off.test.ts` (FR-071): with `blog` switched off the next manifest names no blog file, other files unchanged and not rebuilt, the file route answers `404` for a blog file; switched on, the blog files return (from the kept generation, then rebuilt).
- [ ] T048 Generated artefacts: `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`; changeset `.changeset/2667-sitemap-blog.md` (`@endora-commerce/mod-blog`, `@endora-commerce/contracts` minor); docs fragment in `BLOG/docs`.
- [ ] T049 PR-3 verification (as T031 for `mod-blog`).

## Phase 6: Storefront (PR-4)

- [ ] T050 [P] Failing update of `BT/unit/scripts/check-storefront-indexability.test.ts`: the arrays are read from `SF/lib/seo/sitemap-routes.ts`; `/blog` is no longer a static entry and `/blog/[[...slug]]` is a dynamic one; no finding on the resulting tree.
- [ ] T051 Move `SITEMAP_STATIC_ROUTES` (`/`, `/catalog`, `/search`, `/kontakt`) and `SITEMAP_DYNAMIC_ROUTES` (`/p/[slug]`, `/c/[slug]`, `/[...slug]`, `/blog/[[...slug]]`) to `SF/lib/seo/sitemap-routes.ts` with their doc comment; repoint `backend/scripts/check-storefront-indexability.ts` and `SF/lib/seo/llms-txt-base.ts`; follow `specs/conventions/check-estate.md` for the read size (re-measure only if the band refuses). T050 green.
- [ ] T052 [P] [US1] [US6] Failing `SF/test/seo/sitemap-index-route.test.ts`: `ready` ⇒ index with `sitemap-pages.xml` first then the backend files on the manifest's origin; `none` ⇒ empty index `200` `[OQ-7]`; `pending` ⇒ `503` `Retry-After: 120`; `MODULE_DISABLED` ⇒ `404` `[OQ-3]`; unreachable ⇒ `503` `Retry-After: 300`; the channel header is sent.
- [ ] T053 [P] [US1] [US4] Failing `SF/test/seo/sitemap-file-route.test.ts`: `sitemap-pages.xml` lists the static routes in every channel language under each prefix with `pageAlternates` alternates and no `lastmod`; any other valid name streams the backend body and forwards `ETag`, `Last-Modified`, `Cache-Control`, and `304`; an invalid name is `404` without a backend call.
- [ ] T054 [P] [US1] Failing `SF/test/seo/sitemap-rewrite.test.ts`: `next.config.js` `rewrites().beforeFiles` maps `/sitemap-products-3.xml` and `/sitemap-pages.xml` to `/seo-sitemaps/:file` and not `/sitemap-x.html` or `/a/sitemap-products-1.xml`; `middleware.ts` treats the names as files (no language parsing, no redirect step); `robots-directive.ts`' matcher excludes them as it excludes `sitemap.xml`; `RESERVED_TOP_LEVEL_SEGMENTS` names `sitemap.xml` and `seo-sitemaps`.
- [ ] T055 [US1] Implement `SF/app/sitemap.xml/route.ts`, `SF/app/seo-sitemaps/[file]/route.ts`, `SF/lib/seo/sitemap-proxy.ts`, the rewrite, the middleware and matcher changes and the reserved segments; add the file pattern to spec 213's `PROTECTED_PATHS` in `CON/` if it exists (else hand it to 213 in the PR). Delete `SF/app/sitemap.ts` and `SF/test/seo/sitemap-{products,language,cms,blog-prefix,closed-store}.test.ts` after moving each still-valid assertion (closed store, CMS home page, language prefixes) into T052/T053 or the backend sources' tests; 213's storefront sitemap filter is handled by T055a. T052 – T054 green.
- [ ] T055a [US2] Settle `specs/213-url-redirects/` T060/T062 (research R-18; do **not** edit 213's files). Check whether they have landed (`git log --oneline -- storefront/test/seo/sitemap-redirects.test.ts` and the filter in `SF/app/sitemap.ts`). **Landed**: confirm each still-meaningful assertion of 213 T060 — public rules only, a lazy rule's live source kept, no map ⇒ nothing omitted — exists in T019 / T019a (add it there if not), then delete `SF/test/seo/sitemap-redirects.test.ts` with `SF/app/sitemap.ts`; the behaviour is now carried by the central filter. **Not landed**: they are dropped — nothing to write. Either way, state in the PR description which case applied, for 213's tracking.
- [ ] T056 [P] [US6] Failing additions to `SF/test/seo/robots-system-rules.test.ts`, `robots-txt-route.test.ts` and `llms-txt-base.test.ts`: `Sitemap:` / the `llms.txt` link use the crawler files' `sitemapUrl`; `null` ⇒ no line and no link; `seo` disabled ⇒ no line `[OQ-3]`; member absent (older backend) ⇒ today's `absoluteUrl('/sitemap.xml')`, byte for byte.
- [ ] T057 [US6] Implement in `SF/lib/seo/crawler-policy.ts`, `robots-system-rules.ts`, `robots-txt.ts`, `llms-txt-base.ts`. T056 green.
- [ ] T057a [P] [US7] Failing `SEO/src/manifest.test.ts` (create if absent) `[OQ-3]` (FR-074): the manifest `description` — what the platform modules screen shows beside the switch — says that switching `seo` off withdraws every channel's sitemap and `Sitemap:` line and so removes discoverability, beside the existing `NOINDEX` sentence; `module.description` in `SEO/i18n/en.json` equals the manifest's English, and `SEO/i18n/pl.json` carries the Polish sentence (asserted to differ from the English and to name the sitemap, *mapa witryny*). Keep `packages/platform/src/lifecycle/module-text.ts`'s keys (`module.description`) unchanged.
- [ ] T057b [US7] Rewrite the description in `SEO/src/manifest.ts` and `module.description` in `SEO/i18n/{en,pl}.json` (English, e.g.: "… Switching it off withdraws the default robots directive …; it also withdraws every channel's sitemap and the `Sitemap:` line in robots.txt, so search engines lose the shop's sitemap-based discoverability; custom robots.txt instructions and llms.txt are withdrawn with it."); `manifests:generate`; `pnpm --filter backend run check:language`. T057a green.
- [ ] T058 [P] [US1] Failing `SF/test/seo/sitemap-parity.test.ts` (SC-006, spec 213 T059): for a fixture manifest, the URL set reachable from the storefront index (minus `sitemap-pages.xml`) equals the set reachable from the backend's `GET /api/v1/catalog/sitemap.xml`; and `BT/integration/seo/sitemap-alternates-parity.test.ts` (SC-007): for one product, category, CMS page and blog post in a two-language channel the sitemap alternates equal the page-head alternates the storefront renders. Green with T055.
- [ ] T059 [P] Changeset `.changeset/2667-sitemap-storefront.md` for `@endora-commerce/cli` (the storefront reference it scaffolds): what a scaffolded storefront now serves and the custom-storefront contract `[OQ-2]`.
- [ ] T060 PR-4 verification: `pnpm --filter storefront run typecheck`, `lint`, `test`, `build`; `pnpm --filter backend run check:storefront-indexability`; T031's commands.

## Phase 7: US5 — admin (PR-5)

- [ ] T061 [P] [US5] Failing `BT/contract/seo/sitemap-admin.contract.test.ts`: list rows carry `state`, `advertised`, `fileCount`, `indexUrl`, `sharedHostWith` (two channels on one host), `lastError`; `GET …/:channelCode/files` lists the served files (absent contributor ⇒ `withheld: true`); `POST …/regenerate` answers `202` and a second call does not queue another; `GET …/xml?file=` serves a file, without `file` the index, `409 SITEMAP_NOT_BUILT` when never built; unknown channel `404`; all gated `catalog:write`.
- [ ] T062 [US5] Implement in `SEO/src/backend/routes.ts` and `sitemap-serve.service.ts`; add `SITEMAP_NOT_BUILT` to `errorCodes` in `SEO/src/manifest.ts` with sentences in `SEO/i18n/{en,pl}.json`. T061 green.
- [ ] T063 [P] [US5] Failing `SEO/src/admin/pages/SeoPage.test.tsx`: row expands to the file table; state badges; polling while `queued`/`building` stops on unmount; duplicate-host warning; "not advertised" info; preview/download per file; every `seo.sitemap.*` key used exists in both `en.json` and `pl.json`; type labels through `defineEnumLabels`.
- [ ] T064 [US5] Implement the card in `SEO/src/admin/pages/SeoPage.tsx` with admin-kit `Table`, `Collapsible`, `Badge`, `Alert` (UX laws, `.claude/skills/ux-laws/SKILL.md`: loading, empty, error and busy states); strings in `SEO/i18n/{en,pl}.json`; `open-seo` keywords gain `sitemap index` and the `keywordsKey` bundle the Polish keywords. T063 green.
- [ ] T065 [P] [US7] Failing addition to the admin off-state test for `seo`: with the module off the card and the palette action are absent; then make it green if it is not.
- [ ] T066 Generated artefacts (`composer:generate` for i18n bundles and actions), changeset `.changeset/2667-sitemap-admin.md` (`@endora-commerce/mod-seo` minor), PR-5 verification including `pnpm --filter admin run test`.

## Phase 8: Documentation and release (PR-6)

- [ ] T067 [P] Complete `SEO/docs/seo.md` (English): the index and files, naming and limits, what qualifies per type `[OQ-6]` `[OQ-8]`, `lastmod`, alternates, images `[OQ-4]`, freshness bounds, the worker and the no-queue fallback, robots and `llms.txt`, off-state `[OQ-3]`, the admin card, the custom-storefront contract (the two backend routes and the root-level rewrite) `[OQ-2]`, `lastmod`'s source per type `[OQ-5]`, extension: contributing a source — the declared registry, the change relay, and that the central filters apply without the contributor doing anything (spec 218; FR-028, FR-081).
- [ ] T067a [US7] `[OQ-3]` (FR-073) In `SEO/docs/seo.md` § *When the module is switched off*, directly beside the existing warning that **a channel set to `NOINDEX` becomes indexable again**, add the matching warning: switching `seo` off now also withdraws every channel's sitemap (`/sitemap.xml` and its files answer "not found") and the `Sitemap:` line in `robots.txt`, which removes the shop's sitemap-based discoverability; switching it back on serves the last built sitemap and queues a rebuild.
- [ ] T068 Polish counterpart of T067: `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/seo.md` and its `docs/translation-cache/pl/` pin (`docs/docs/contributing/documentation-i18n.md`); `pnpm --filter backend run check:docs-translations`.
- [ ] T068a [US7] `[OQ-3]` (FR-073) Polish counterpart of T067a in the same Polish page's off-state section, beside the Polish `NOINDEX` warning; re-pin the translation cache; `check:docs-translations` green.
- [ ] T069 [P] Correct the owner pages EN + PL where they describe the sitemap: `CAT/docs/catalog.md`, `CAT/docs/catalog/url-keys-and-redirects.md`, `CMS/docs/cms/index.md`, `packages/modules/sales_channels/docs/sales_channels/index.md` (the storefront URL setting now also feeds `robots.txt`), `BLOG/docs` (blog in the sitemap), and their Polish copies.
- [ ] T070 Upgrade note in `docs/docs/upgrading-an-instance/<release then open>.md` + Polish copy: `/sitemap.xml` is now an index at the same address (resubmission optional, no redirect needed); `GET /api/v1/catalog/sitemap.xml` answers the index without `sitemap-pages.xml` — **Breaking** `[OQ-2]`: name the case of a custom storefront that proxies this address as a flat `/sitemap.xml`, and give both adaptations with code — (a) keep the proxy and add the root-level rewrite plus a route handler proxying `GET /api/v1/storefront/seo/sitemap/files/:name`, or (b) render the index from `GET /api/v1/storefront/seo/sitemap` as the reference storefront does; switching SEO off now withdraws the sitemap and the `Sitemap:` line, removing discoverability `[OQ-3]`; `robots.txt` names the channel's storefront URL setting, so set it per channel; the first build after the upgrade runs on the worker (index answers `503` until then); `sitemap_cache` dropped; `changefreq`/`priority` no longer emitted and `lastmod` is now the entity's real modification time `[OQ-5]`; product images are the main image only, absolute `[OQ-4]`; categories now also require an active ancestor chain and channel membership `[OQ-6]`; blog lists the index, categories and every published post, never tags or `?page=N` `[OQ-8]`.
- [ ] T071 `pnpm --filter backend run composer:generate` (module docs copies are not committed; the generated map is), `pnpm --filter docs run build`.
- [ ] T072 Final verification: `pnpm run check:naming && pnpm run check:language`, `pnpm --filter backend exec vitest run --config vitest.unit.config.ts test/unit/docs`, `pnpm --filter backend run check:module-docs`, the targeted suites of every PR; dispatch `backend-suite.yml` on `master` after merge (D-198 keeps it off pull requests) and confirm green.

## Dependencies

- Phase 2 blocks everything. T012/T014/T016 need T008; T018 needs T006, T008, T010; T022 needs T018.
- T019a needs T007 (its fixture source), T018 and T019. T033a/T033b need T012, T016 and T033; T044a
  needs T033. T007a runs from PR-1 on and gates every PR's verification.
- T055a runs inside PR-4, before `SF/app/sitemap.ts` is deleted. T057a/T057b ship in PR-4; T067a/T068a in
  PR-6, in the same release.
- PR-2 (Phase 4), PR-3 (Phase 5), PR-5 (Phase 7) can proceed in parallel after PR-1.
- PR-4 needs PR-1; its blog index assertions need PR-3.
- PR-6 last.

## Traceability (FR → tasks)

| FR | Tasks |
| --- | --- |
| FR-001 – FR-003 | T023, T024, T055, T058 |
| FR-010 – FR-016 | T003 – T006, T017, T018, T023, T052 – T055 |
| FR-020 – FR-023 | T011 – T016, T028, T045, T046 |
| FR-024 | T019, T019a, T055a |
| FR-025, FR-027 | T017, T025, T052 |
| FR-026 | T020 |
| FR-028 | T019a, T055a |
| FR-030, FR-033 | T005, T011, T013, T015, T017, T045 |
| FR-031, FR-032 | T005, T011, T058 |
| FR-040 – FR-045 | T017, T021, T022, T032 – T039, T033a, T033b, T044a |
| FR-050 – FR-054 | T023, T025, T056, T057, T070 |
| FR-060 – FR-063 | T061 – T066 |
| FR-070 – FR-072 | T027, T036, T040, T047, T065 |
| FR-073 | T067a, T068a |
| FR-074 | T057a, T057b |
| FR-080 – FR-082 | T003, T007, T007a, T008, T019a, T033a, T036, T063 |
| FR-090 | T030, T067 – T070 |

## Owner-ruling index (ruled 2026-12-17; tags kept for traceability)

| Ruling | Tasks |
| --- | --- |
| OQ-1 no per-language files; an entity's languages and alternates together | T005, T017 |
| OQ-2 legacy backend route answers the index without the pages file — breaking, upgrade note names the proxy case | T002, T023, T059, T067, T070 |
| OQ-3 SEO off ⇒ no sitemap (404), no `Sitemap:` line; docs and activation description warn, EN + PL | T027, T052, T056, T057a, T057b, T067, T067a, T068a, T070 |
| OQ-4 main product image only, absolute, publicly reachable | T005, T011, T067, T070 |
| OQ-5 no changefreq / priority; truthful `lastmod` with a source per type | T005, T011, T013, T015, T017, T045, T067, T070 |
| OQ-6 categories = member ∩ served by the storefront | T013, T067, T070 |
| OQ-7 noindex channel ⇒ empty index, no `Sitemap:` line | T017, T025, T036, T052 |
| OQ-8 blog index, categories, published posts; no tags, no `?page=N` | T045, T067, T070 |
| Declared registry, no hand-kept list (FR-081) | T003, T007, T007a, T019a, T033a, T033b, T036, T044a |
| Central 213 filters on every source (FR-028); 213 T060/T062 settled | T019a, T055a |
