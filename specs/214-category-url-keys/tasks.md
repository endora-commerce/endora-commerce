---
description: "Task list for feature 214 — category URL keys per sales channel and language"
---

# Tasks: Category URL keys per sales channel and language

**Input**: `specs/214-category-url-keys/` — `plan.md`, `spec.md`, `research.md` (R-1 – R-22),
`data-model.md`, `contracts/` (`admin-api.md`, `storefront-api.md`, `ports-and-events.md`,
`csv-format.md`), `quickstart.md`.
**Measured against**: `origin/master` `d7693f88` (re-checked at `f3825832ea`); spec 213 at `origin/feat/213-url-redirects` `c128a4ab28`.

**Tests**: required — Constitution III (TDD, NN). In every phase a test task comes **before** the
implementation task it proves and must be seen **failing** first. Each PR ends with its own
verification task.

**Rulings**: Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override
(spec.md § *Rulings*), OQ-5 included (the legacy-spelling 308, allowed with six conditions, research
R-21). Nothing blocks on them any more; § *Ruling traceability* at the end lists the
tasks each ruling shaped. The feature is delivered **breaking** (`minor` with a *Breaking* paragraph,
D-225).

**Review of `819af306ad`**: B1, S1–S7 and N1–N6 are folded in; § *Review traceability* at the end
maps each to its tasks.

**Branching**: every PR below targets `integration/214-category-url-keys`, never `master`; the branch
reaches `master` as one merge request behind the release gate (plan.md § *Release gate*, T061, T062).

**Release gate — merge order and release hold** (coordinator ruling, 2026-12-18; plan.md § *Release
gate*): (1) spec 213's integration MR merges into `master` without its T041b (the category address
source); (2) then 214's integration MR (T062); (3) then 213's T041b together with 214's T061, in the MR
right after 214's. **No release is cut until all three are on `master`.** And (owner ruling,
2026-12-18) issue #2741 — raising the platform's Fastify `maxParamLength` so 160-character keys reach
named-parameter routes — must be merged before 214's integration MR; then the category resolve route
goes back from the wildcard to `:key` (plan.md § *Release gate*, part 4).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 per-language address, US2 uniqueness, US3 upgrade, US4 admin,
  US5 file and port, US6 former keys via spec 213)
- Paths: `CON/` = `packages/contracts/src/`, `CAT/` = `packages/modules/catalog/`,
  `IE/` = `packages/modules/import_export/`, `SF/` = `storefront/`, `BT/` = `backend/test/`

## Shipping: phases → pull requests

| PR | Phases | Ships | Depends on |
| --- | --- | --- | --- |
| **PR-1** model, migration, writer, admin API | 1, 2, 3 | contracts, migration (grammar, de-dup, ties, record), entities, upgrade announcer, writer, Commands, admin API, ports, events, error codes | — |
| **PR-2** resolution and emitters | 4 | resolve endpoint (legacy 308, case redirect, cache-keyed URL), read fields, storefront page and every emitter, `seo`, `megamenu`, guard, bench | PR-1; **same release as PR-1** |
| **PR-3** admin section | 5 | category panel section, shadow confirmation, upgrade-rename notice, i18n, a11y | PR-1 |
| **PR-4** categories file | 6 | adapter columns, `urlKey` alias, id identity and export round trip, conflicts | PR-1 |
| **PR-5** spec 213 interplay | 7 | 213's category source on 214's address functions, check order in `/c/[slug]`, observed-move tests, redirect-shadow check, release-gate test | PR-1, PR-2 + spec 213's integration MR on `master` (rebase first) |
| **PR-6** docs and upgrade note | 8 | catalog + import_export pages EN/PL, upgrade note | all |
| **Integration MR** | 9 | `integration/214-category-url-keys` → `master` | all (PR-4 named by the release gate) + release gate |

Every PR: its own changeset under `.changeset/`, its own docs fragment, and — when it adds a
migration, entity, error code, port method or manifest field — `pnpm --filter backend run
composer:generate`, `pnpm --filter backend run manifests:generate` and `pnpm install --lockfile-only`
with the generated files committed.

---

## Phase 1: Setup (PR-1)

- [x] T001 Scaffold the migration: `pnpm --filter backend run migration:new -- --module catalog --name category_url_keys` (file lands in `CAT/src/migrations/`; do not pick a number or rename the class).
- [x] T002 [P] Add `.changeset/2670-category-url-keys-model.md` (`@endora-commerce/contracts`: minor, `@endora-commerce/mod-catalog`: minor) describing the tables, the stricter Global-key uniqueness, the admin API fields, the port methods and the event. Bump `minor` (`major` is refused in 0.x, D-225) with a **Breaking** paragraph: Global keys unique among all live categories (`409 CATEGORY_SLUG_TAKEN` where per-parent duplicates were accepted); duplicate live slugs renamed on upgrade (renamed duplicates were unreachable before); slugs outside the key grammar respelled, their old spelling answering a 308; every change recorded in `category_upgrade_slug_renames` (research R-8, R-21).

## Phase 2: Foundational — contracts, migration, entity, writer (PR-1)

**Contracts**

- [x] T003 [P] [US1] Failing `CON/category-url-keys.test.ts`: `categoryUrlKeySchema` (grammar, 160, normalised input), `categoryChannelUrlKeyWriteSchema` (`{ inherit: true }`, `null` refused, language optional/null), `categoryLogicalPath` (encoding), `categoryPath` (prefix on/off for the default language, non-default language — vectors copied from `product-url-keys.test.ts`), `categoryPagePathsSchema` (requires `xDefault`), `categoryKeyResolutionSchema` (discriminated, `permanent` required), `categoryUrlKeysResponseSchema` (incl. `upgradeRenames` with `id`, `reason`, `tie`, `legacyRedirect`, `legacyRedirectPaths`), `CategoryUrlKeyWriteOutcome` shapes (incl. optional `warnings`), `confirmRedirectShadows` (≤ 200 normalised keys), the `CATEGORY_URL_KEY_SHADOWS_REDIRECT` details schema.
- [x] T004 [US1] Implement `CON/category-url-keys.ts` and export it from the package index; T003 green.
- [x] T005 [P] [US1] Failing additions to `CON/category-events.test.ts` (`categoryUrlKeysUpdatedEventSchema`) and a schema test that `categoryNodeSchema` requires `urlKey` and keeps `slug`, and that `create/updateCategoryRequestSchema` accept an optional `channelUrlKeys` (≤ 2 000).
  - *PR-1 status (partial):* the event schema and the `channelUrlKeys` request fields are done and tested; `categoryNodeSchema`'s `urlKey`/`path` moved to PR-2 with their producers (research.md *Implementation notes — PR-1*, N-1).
  - *PR-2:* `categoryNodeSchema` requires `urlKey`, `path` and `slug` (`CON/category-read-fields.test.ts`); with PR-1's part, T005 is complete.
  - *PR-2 rework (owner ruling, 2026-12-18):* `path` is dropped from the wire; the test now holds that the schema requires `urlKey` and `slug` and carries no `path`, and that `categoryLogicalPath(urlKey)` builds the link.
- [ ] T006 [US1] Extend `CON/catalog.ts`: `CategoryNode` + `categoryNodeSchema` (`urlKey`), `productDetailSchema.categories[]` (`urlKey`), `channelUrlKeys` on both request schemas, `categoryUrlKeysUpdatedEventSchema`, `CatalogCategoryReadPort.effectiveUrlKeys` and `CatalogCategoryCommandPort.setUrlKeys` with the doc blocks of `contracts/ports-and-events.md` §1–§2, `CategoryImportRow.id?`/`urlKeys?`; update `CatalogCategoryRecord.slug`'s doc comment ("the Global URL key"). Widen `BulkImportReport.fieldErrors`' doc comment in `CON/import-export.ts`. Add the `url_key_shadows_redirect` member to `BulkImportReport.warnings`' union. Add `CATEGORY_URL_KEY_TAKEN`, `CATEGORY_NOT_FOUND` and `CATEGORY_URL_KEY_SHADOWS_REDIRECT` to `CON/errors.ts`. T005 green; `pnpm --filter @endora-commerce/contracts run typecheck` passes with producers stubbed in T020/T030.
  - *PR-1 status (partial):* done except `CategoryNode`/`categoryNodeSchema` and `productDetailSchema.categories[]` `urlKey`/`path` (PR-2, with their producers) and `CategoryImportRow.id?`/`urlKeys?` plus the `fieldErrors` doc comment (PR-4, with the import writer) — research.md *Implementation notes — PR-1*, N-1. `CATEGORY_URL_KEY_SHADOWS_REDIRECT` is not yet in `CON/errors.ts`: it is declared with its raise site in T064/T067 (N-5).
  - *PR-2:* `CategoryNode`/`categoryNodeSchema` and `productDetailSchema.categories[]` carry `urlKey`/`path`. Left for PR-4: `CategoryImportRow.id?`/`urlKeys?` and the `fieldErrors` doc comment.
  - *PR-2 rework (owner ruling, 2026-12-18):* `path` is removed from both; `urlKey` stays required, and `categoryLogicalPath` is documented as the consumer's way to build the link.

**Migration and entity**

- [x] T007 [US3] Failing `BT/integration/catalog/category-url-keys-migration.test.ts` on a seeded database at the previous migration: (a) distinct slugs ⇒ unchanged, no key rows; (b) two live `akcesoria` under different parents, one inactive ⇒ the active one keeps it, the other becomes `<parent slug>-akcesoria`; (c) both active ⇒ the one first in the tree's depth-first order (`sort_order`, `created_at`, `id`) keeps it; (d) a renamed candidate that is itself taken ⇒ `-2`; (e) a root duplicate ⇒ `akcesoria-2`; (f) a 160-character slug ⇒ cut, trailing hyphen trimmed; (g) soft-deleted duplicates untouched; (h) afterwards `categories_slug_live_unique` refuses a duplicate live slug and `categories_parent_slug_unique` is gone; (i) the exclusion constraint refuses two categories with one key on one channel and accepts it on two channels; (j) a second run is a no-op; (k) `down()` restores the per-parent index and keeps `category_upgrade_slug_renames` and the renamed slugs; (l) every rename of (b)–(f) is one `category_upgrade_slug_renames` row (category id, old slug, new slug, `renamed_at`) and nothing else is — a database with no duplicates leaves the table empty; (m) the migration emits one NOTICE per rename naming the three values (captured through the connection's notice handler); **grammar (review B1)**: (n) `Akcesoria`, `akcesoria_ogrod`, `wiertarki.html`, `Łódź-ŁĄCZNIKI` become `akcesoria`, `akcesoria-ogrod`, `wiertarki-html`, `lodz-laczniki` (through `slugify`), reason `grammar`, `legacy_redirect` true on the served holder; a slug with no Latin letter or digit becomes `category-<8 hex of the id>`; a 200-character slug is cut to 160; (o) `Akcesoria` and `akcesoria` both reachable ⇒ `akcesoria` keeps its slug, `Akcesoria` becomes `<parent slug>-akcesoria`, reason `grammar_and_duplicate`, `legacy_redirect` true; (p) `Akcesoria` held by two categories under different parents ⇒ only the one the tree reached first has `legacy_redirect` (the partial unique index holds); **the same with the two parents at equal `sort_order`** ⇒ the legacy row of the earlier `created_at` (then lower `id`) holder has `legacy_redirect = true` and `tie = true`, asserted by id, and the old spelling's 308 leads to that holder (re-review N-D; ruling OQ-5 condition 6); (q) **ties (S1; ruling OQ-5 condition 6)**: two reachable duplicates under siblings with equal `sort_order` ⇒ `tie = true` on the renamed row, and the **deterministic winner** asserted by id: the one with the earlier `created_at` keeps the slug, and with equal `created_at` the lower `id`; the same fixture loaded into a second database in the opposite insertion order (different heap order) gives the identical winner and identical new slugs; with distinct `sort_order` ⇒ `false`; one the other's ancestor ⇒ `false`; (r) **N3**: a child whose parent is renamed in the same pass gets `<parent's new slug>-<slug>`; (s) every row has `announced_at` null; (t) the two pre-upgrade queries of data-model.md §5b agree with the migration (grammar rows; `tie` on exact and case-only pairs); (u) the migration imports `slugify` from `@endora-commerce/contracts` — no second slug builder (`check:diacritic-folds` green), and every `grammar*` row's target spelling equals `slugify(old_slug, { maxLength: 160 })` computed in the test (pinning (n) to `slugify`'s output, not to hand-written strings alone); (v) **`up → down → up`** succeeds, the second `up` inserts no row and changes no slug (re-review N-B); after `down()` the old spelling is not a stored slug (it no longer resolves on the rolled-back code).
- [x] T008 [US3] Implement the migration from T001 per data-model.md §2 and §5: `category_url_keys` with its constraints and indexes, `create extension if not exists btree_gist`; `category_upgrade_slug_renames` with its columns, check constraint and indexes, all `if not exists`; steps 2–5 of research R-8 in TypeScript inside `up()` — `this.execute` read, in-memory plan (grammar, de-dup, ties), parameterised `update`/`insert` writes, then one closing `do $$ … $$` block raising a `NOTICE` per row this run inserted; index swap with `drop index if exists` / `create unique index if not exists`; doc block stating that `down()` keeps the record and the renamed slugs and that after `down()` an old spelling no longer resolves. T007 green.
- [x] T009 [P] [US1] Add `CAT/src/backend/entities/category-url-key.entity.ts` (`@GlobalEntity()`, no `@Unique`, doc block with I-1 – I-4 and "the one writer is `CategoryUrlKeyService`"); add `category-upgrade-slug-rename.entity.ts` (`@GlobalEntity()`, rows created only by the migration and never deleted, data-model.md §5a); rewrite `category.entity.ts`' class doc for `slug`. Register the entity in the module's entity array in `CAT/src/backend/index.ts` (beside `ProductUrlKey`); `@GlobalEntity()` is its tenancy classification (research R-15).
- [x] T068 [US3] Failing `CAT/src/backend/workers/category-upgrade-announce-worker.test.ts` and `BT/integration/catalog/category-upgrade-announce.test.ts` (review S2, re-review N-C, research R-22): boot with unannounced rows enqueues **one** job (fixed `jobId`; two compositions booting together ⇒ still one) and returns without emitting; boot with none ⇒ one `exists` select, nothing enqueued; the job is added with `attempts: 5`, exponential backoff, `removeOnComplete` and `removeOnFail`; **failed mid-way, next boot finishes** (delta review F2): a job made to fail after its first chunk on every attempt is removed after the last one, the next boot enqueues a fresh job with the same id, and it announces the remaining rows; **at-least-once** (F3): each chunk claims up to 200 rows (`announcing_at`, `for update skip locked`, 10-minute lease), emits, then sets `announced_at`; a process killed after the emits and before `announced_at` leaves the chunk claimed, and after the lease the next run re-emits exactly those rows; two live consumers never claim one row at once; a topmost renamed category gets `category.updated.v1`, one with a renamed ancestor gets `category.url_keys.updated.v1` instead; every payload parses against its contract schema (`eventId`, `occurredAt`, `categoryId`); `catalog:categories` is revalidated once per chunk; a re-run after completion emits nothing; the consumer exists only where `processRunsWorkers`. **Bench** `BT/perf/catalog/category-upgrade-announce.bench.ts`: 10 000 renames — the boot hook returns in < 50 ms, each chunk's transaction < 1 s, the job completes, events = 10 000 with `category.updated.v1` only for the topmost.
- [x] T069 [US3] Implement `CAT/src/backend/workers/category-upgrade-announce-worker.ts` (queue factory, chunked processor, consumer gated on `processRunsWorkers`, `onClose`) after `quote_requests/…/rfq-expiry-sweep-worker.ts`, `catalogCategoryRevalidator.batch()`, and the enqueueing `ctx.onBoot` in `CAT/src/backend/index.ts`. T068 green.
- [x] T010 Run `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`; commit the migrations and entities registries.

**The one writer**

- [x] T011 [US2] Failing `CAT/src/backend/services/category-url-key.service.test.ts` (unit, pure planning) and `BT/integration/catalog/category-url-key-writer.test.ts` (database): effective key rule (C×L → C → Global); I-1, I-2, I-3 refusals in `interactive` mode with `CATEGORY_SLUG_TAKEN` / `CATEGORY_URL_KEY_TAKEN` and `conflicts[]` naming holder id + name; same text at several scopes of one category accepted; `integration` mode skips and reports (`written: false`, `kind: 'current'`) and writes the rest; `SCOPE_INVALID` for an unknown channel or a language not offered; `{ inherit: true }` removes; an orphan row (language dropped) can be removed and keeps reserving; normalisation (NFC, case); a residual `23P01`/`23505` maps to 409; `changed: false` for a no-op; `before`/`after` lists sorted; every sales channel accepted, no membership check; the 1 000-new-keys limit in integration mode.
- [x] T012 [US2] Failing concurrency test `BT/integration/catalog/category-url-key-concurrency.test.ts`: 100 parallel writes giving two categories the same Global key, and the same Channel key, never both succeed (SC-004).
- [x] T013 [US2] Generalise `lockUrlKeys` in `CAT/src/backend/services/url-key.service.ts` with a prefix parameter (default the product prefix; no behaviour change — the product tests stay green untouched).
- [x] T014 [US2] Implement `CAT/src/backend/services/category-url-key.service.ts` (`lockAndCheck`, `read` for the admin GET, `effectiveKeysFor(categoryIds, channel)`), reusing `effectiveKeyAt`/`keysInChannel`; lock prefix `catalog.category-url-key:`. T011, T012 green.
- [x] T015 [P] [US6] Implement `CAT/src/backend/services/category-storefront-paths.ts` — `categoryStorefrontPaths`, `listCategoryStorefrontPaths`, `classifyCategoryPaths` with the signatures of `contracts/ports-and-events.md` §4 (or extend spec 213's file if its PR-2 landed first — same signatures); failing-first test `category-storefront-paths.test.ts`: reachable only (inactive ancestor ⇒ absent), every sales channel × language with no membership filter, effective logical paths, stable paging by id; `classifyCategoryPaths` marks live the effective key, an overridden Channel key and an overridden Global key at L, and **not** a key that is only another language's effective key (resolve step 3) nor an inactive category's key.
- [x] T016 [US2] Failing `BT/unit/catalog/category-url-key-writer-ownership.test.ts` (the `url-key-writer-ownership.test.ts` precedent): no file of `CAT/src` other than the writer writes `category_url_keys` or assigns `Category.slug` — the scaffolded migration is excepted **by path**, with the XIII reason of plan.md § *Complexity Tracking*; no file other than the migration and the announcer (`announced_at` only) writes `category_upgrade_slug_renames`. Green after T017.

## Phase 3: Commands, admin API, ports, events (PR-1)

- [x] T017 [US2] Failing additions to `CAT/src/backend/commands/category.commands.test.ts`: `category.create` with `slug` + `channelUrlKeys` writes through the writer, refuses a taken key with nothing written, records `after.urlKeys`; `category.update` with a slug change and/or `channelUrlKeys` records `slug` and `urlKeys` before/after and `changedFields: ['urlKeys', …]`, emits `category.url_keys.updated.v1`, and `category.updated.v1` only when the Global key changed; a no-op update records nothing; `category.delete` removes the key rows and lists them in `before.urlKeys`; new `category.url_keys.set` (integration mode, outcomes, one audit entry, events). Then route the three factories through the writer and add `makeSetCategoryUrlKeysCommand` in `CAT/src/backend/commands/category.commands.ts`.
- [x] T018 [P] [US4] Failing contract test `BT/contract/catalog/category-url-keys-admin.test.ts`: `GET /api/v1/admin/catalog/categories/:id/url-keys` (`catalog:read`; every channel × language in `effective` with `source` and prefixed `path`; `applies: false` on an orphan; `upgradeRenames` lists the category's record rows with `reason`, `tie`, `legacyRedirect`, empty otherwise; 404s), `POST`/`PATCH` with `channelUrlKeys` (`catalog:write`; 409 `CATEGORY_URL_KEY_TAKEN` and `CATEGORY_SLUG_TAKEN` details per `contracts/admin-api.md` §3; 422s; one audit entry), the Polish message under `Accept-Language: pl`.
- [x] T019 [US4] Implement the routes in `CAT/src/backend/routes.admin.ts` and `category-admin.service.ts`; declare `CATEGORY_URL_KEY_TAKEN` and `CATEGORY_NOT_FOUND` in `CAT/src/manifest.ts`' error list beside `CATEGORY_SLUG_TAKEN`, with sentences in `CAT/i18n/{en,pl}.json`. T018 green.
- [x] T071 [US4] Failing `CAT/src/backend/commands/category.commands.test.ts` additions and `BT/contract/catalog/category-former-spellings.test.ts` (an addition beyond ruling OQ-5, kept pending the migration session's confirmation — if dropped, delete T071, T072 and the T040/T041 action; delta review F1): `category.former_spelling.disable` sets `legacy_redirect = false` and `legacy_redirect_disabled_at`, never deletes the row; one audit entry whose `after` is the record with the flag cleared (data-model.md §6); undo restores flag and timestamp **from the Command's revert record** (the test empties the audit entry's state first to prove it is not read), the 308 answers again, and undo emits `category.url_keys.updated.v1` as the Command does; `POST …/categories/:id/former-spellings/:renameId/disable` needs `catalog:write` (403 with `catalog:read` only), answers 204, 404 for another category's row, an already-disabled row or an unknown id; no route creates or edits a row.
- [x] T072 [US4] Implement the Command in `CAT/src/backend/commands/category.commands.ts` and the route in `CAT/src/backend/routes.admin.ts`. T071 green.
- [x] T020 [P] [US5] Failing `CAT/src/backend/services/catalog-category-command-port.test.ts` additions for `setUrlKeys` (outcomes, integration mode, `SCOPE_INVALID`, 404, events) and `catalog-category-read.service.test.ts` for `effectiveUrlKeys` (every live category, every channel language, unknown channel ⇒ empty, no reachability filter); implement both in `catalog-category-command-port.ts` and `catalog-category-read.service.ts`.
- [x] T021 [P] [US1] Subscribe `catalog` to `category.url_keys.updated.v1` (`ctx.subscribe`, revalidate `catalog:categories`) in `CAT/src/backend/index.ts`; failing-first test in the module's composition test. The event is internal: it is **not** pushed into `webhookEventRegistry` (catalog offers only its three product events), and `packages/modules/webhooks/src/backend/bridged-equals-offered.test.ts` stays green.
- [x] T022 [P] Docs fragment: add a *Categories* section to `CAT/docs/catalog/url-keys-and-redirects.md` (key model, uniqueness, admin API, errors) and note the stricter Global-key uniqueness in `CAT/docs/catalog/category-server-side-writes.md`; English only here, Polish in PR-6.
- [x] T023 PR-1 verification: `pnpm run build:packages`; `pnpm -r run typecheck`; `pnpm -r run lint`; `pnpm --filter backend run test:unit:fast`; targeted `vitest run` of every test above and of the existing product URL-key tests (`url-key.service.test.ts`, `BT/**/url-key*`) to prove T013 changed nothing; `pnpm --filter '!backend' run test` for `contracts` and `mod-catalog`; `pnpm run check:naming && pnpm run check:language`; `check:module-boundary`; `composer:generate`/`manifests:generate` produce no diff.

## Phase 4: Resolution and emitters — US1, US2 (PR-2)

**Backend**

- [x] T024 [P] [US1] Add `.changeset/2670-category-url-keys-storefront.md` (`@endora-commerce/mod-catalog`, `@endora-commerce/mod-seo`, `@endora-commerce/mod-megamenu`, `@endora-commerce/cms-components`: minor or patch per change).
  - *PR-2:* `.changeset/2670-category-url-keys-storefront.md` — contracts, mod-catalog, mod-seo, mod-megamenu, cms-components, all `minor`.
- [x] T025 [US1] Failing `BT/contract/catalog/category-resolve.test.ts`: `GET /api/v1/catalog/categories/resolve/:key` — effective key ⇒ `category` with `globalKey` and `paths` (canonical, one alternate per channel language, `xDefault` on the default language's key); Global key overridden at L ⇒ 308 redirect; Channel key overridden by C×L ⇒ 308; another language's key ⇒ 307 to L's address; inactive category or inactive ancestor ⇒ 404 `CATEGORY_NOT_FOUND`, identical to an unknown key; malformed key ⇒ 404 without a query; unresolved channel ⇒ `400 UNKNOWN_SALES_CHANNEL`, answered by the platform before the route runs; a Channel × language row of a language the channel no longer offers never answers — not 200, not 307 (review N2); `?channel=` naming another channel ⇒ `400 VALIDATION_FAILED`, the same code in another case ⇒ 200; `?language=en` on a channel offering `en-US` ⇒ 200 in `en-US`, a tag the channel does not offer ⇒ 200 with the default language's answer, never 400 (re-review N-A); absent parameters ⇒ resolved context (S5); **outside the grammar**: `Drills` ⇒ 308 to `drills`'s address, never 200 (N1); a recorded legacy spelling `Akcesoria` ⇒ 308 to its category's effective address at (C, L) on every channel and language, even when `akcesoria` is another category's key (the legacy step precedes the case fold); a legacy spelling whose category is now inactive ⇒ 404; **ruling OQ-5 condition 1**: after the upgrade change the category's Global key, then set a Channel × language key — the old spelling answers **one** 308 straight to the new effective key at (C, L) each time, never to the upgrade's spelling; **condition 2**: the lookup is exact — `AKCESORIA_OGROD` for a recorded `akcesoria_ogrod` ⇒ 404 (no folding of legacy spellings), while `Drills` for the current key `drills` still answers N1's 308; a spelling switched off by `category.former_spelling.disable` ⇒ 404; **R-21's tie (review of #2740, M-1)**: `Akcesoria` recorded for X while `akcesoria` is Y's live key — X deactivated, or its spelling switched off ⇒ 404, never folded into a 308 to Y; an unknown non-grammar key ⇒ 404 after one read; > 160 code points ⇒ 404 with no read; same answers with `seo` off and with `url_redirects` absent (FR-009); Polish message.
  - *PR-2:* green, 21 cases. Unresolved channel: the kernel refuses an unknown `X-Sales-Channel` with `400 UNKNOWN_SALES_CHANNEL` before any route runs, so the case asserts that, not a 404. The "308 again after undo" check of N-9 is included.
- [x] T026 [US1] Implement `CAT/src/backend/services/category-url-key-resolution.service.ts` (steps 1–7 of research R-4; L from `resolveScopeLanguage` over the `language` tag over `category_url_keys (sales_channel_id, key)`, `categories (slug)` and `category_upgrade_slug_renames (old_slug) where legacy_redirect`, reachability via the ancestor chain, the query-parameter check) and the route in `CAT/src/backend/routes.public.ts`. T025 green.
  - *PR-2:* `category-url-key-resolution.service.ts` plus the wildcard route `GET /api/v1/catalog/categories/resolve/*` in `routes.public.url-keys.ts`. It is a wildcard because Fastify's `maxParamLength` (100) refuses a 101–160-character `:key` before the route runs. The holder read is two indexed lookups joined by `union`: an `or` across both pushed the plan over `jit_above_cost` (~300 ms per resolve, T036).
- [x] T027 [US1] Failing `BT/contract/catalog/category-tree-url-keys.test.ts`: `GET /api/v1/catalog/categories` nodes carry `slug` = Global key, `urlKey` = effective key at the request's channel and language, and no `path` (owner ruling, 2026-12-18); product detail `categories[]` the same; `filter[category]=<Global key>` narrows as before and `filter[category]=<a narrower key>` does not (FR-014). Implement in `catalog-query.service.ts` (one extra statement per tree read, research R-14).
  - *PR-2:* green. One extra statement per tree read (`effectiveCategoryKeysAt`, `scope: 'channel'`).
- [x] T028 [P] [US1] Failing `packages/modules/seo/src/backend/services/sitemap-generator.service.test.ts` additions: one category URL per channel language on its effective key under the language prefix; membership filter unchanged; `category.url_keys.updated.v1` and `category.updated.v1` mark all sitemaps stale (the latter also carries the upgrade announcement, research R-22). Implement through `catalogCategoryReadPort.effectiveUrlKeys` and a `ctx.subscribe` in `packages/modules/seo/src/backend/index.ts`.
  - *PR-2:* green: the unit cases in `sitemap-generator.service.test.ts` and the subscriptions in `BT/integration/seo/category-url-keys-sitemap-stale.test.ts`.
- [x] T029 [P] [US1] Failing `packages/modules/megamenu/src/backend/services/category-tree.test.ts` additions: `localizedCategoryLink` and `expandCategoryTree` build `categoryLogicalPath(effective key)` for the menu's channel and language; and a composition test that `category.url_keys.updated.v1`, `category.updated.v1`, `category.created.v1`, `category.deleted.v1` drop the cached menus through `MegamenuInvalidator` (Redis keys gone, storefront tag posted). Implement in `category-tree.ts`, `cross-module-ports.ts`, `megamenu/src/backend/index.ts`.
  - *PR-2:* green: the unit cases in `category-tree.test.ts` and `BT/integration/megamenu/category-events-invalidate.test.ts` (Redis key gone, revalidation posted). `MegamenuCrossModulePorts.categories` also picks `effectiveUrlKeys`.

**Storefront and page-builder components**

- [x] T030 [US1] Failing `SF/test/catalog/category-resolution.test.ts` (the product `resolution.test.ts` twin): `categoryForKey` returns the id on `category`; 308 on `permanent`, 307 otherwise, query string carried; `resolveCategoryKey` requests `…/resolve/<key>?channel=<code>&language=<code>` and one key resolved on two channels × two languages produces four distinct request URLs whose answers never cross (mocked `fetch` returning a different answer per URL — review S5); the segment is passed as received, not lower-cased; a path failing the `/c/<one segment>` shape ⇒ `notFound()`; 404 ⇒ `notFound()`; other errors rethrown. Implement `SF/app/(catalog)/c/[slug]/resolution.ts` and `resolveCategoryKey` in `SF/lib/api/catalog.ts` (cached per channel and language under `catalog:categories`).
  - *PR-2:* green. `categoryForKey` returns the whole `category` answer, not only the id, because the page needs `globalKey` and `paths` and should not make a second read.
  - *Review of #2740, M-2:* the query string was not carried; `categoryForKey(key, ctx, searchParams)` now appends the request's query to the 308/307 target (after any query the backend's path carries) and checks the shape of the combined path.
- [x] T031 [US1] Failing `SF/test/catalog/category-page-metadata.test.ts`: canonical = `paths.canonical`, alternates = `paths.alternates` + `x-default`; the listing is narrowed by `globalKey`; `basePath`/pagination on the effective key. Rewrite `SF/app/(catalog)/c/[slug]/page.tsx` (remove `findCategory`; node found by id).
  - *PR-2:* green (`category-page-metadata.test.tsx`). `page-alternates.test.ts` now holds the category page to the resolve's `paths`, as it holds the product page; `commerce-pages-locale.test.tsx` mocks `resolveCategoryKey`.
- [x] T032 [P] [US1] Switch emitters to `categoryLogicalPath(urlKey)`: `SF/app/page.tsx`, `SF/app/not-found.tsx`, `SF/app/(catalog)/p/[slug]/page.tsx` (breadcrumb), `SF/app/sitemap.ts` (`categoryPaths`), `packages/cms-components/src/components/CategoryList.tsx`, `CategoryGrid.tsx`; failing-first assertions in their existing tests (or new ones beside them) that a node with `urlKey ≠ slug` links to `categoryLogicalPath(urlKey)`.
  - *PR-2:* green (`SF/test/catalog/category-emitters-path.test.tsx`, `cms-components/src/components/catalog/category-links.test.tsx`). The storefront sitemap asks the tree in each channel language. The demo fallback tiles use `categoryLogicalPath(<demo Global key>)`.
  - *PR-2 rework (owner ruling, 2026-12-18):* every emitter builds `categoryLogicalPath(urlKey)`; cms-components' `CmsCategoryNode`/`CatalogCategoryItem` carry an optional `urlKey` instead of `path`, and `categoryItemPath` falls back to the Global key when it is absent.
- [x] T033 [US1] Failing guard `SF/test/catalog/category-url-emitters.test.ts`: no template literal composing `/c/${…slug…}` under `SF/app`, `SF/components`, `packages/cms-components/src/components`, except the named exceptions of research R-6 — `link-href.ts`/`button-link.ts` (stored Global-key links) and `packages/page-builder-admin/src/email/EmailEditorPane.tsx` (e-mail links; the guard's roots include `packages/page-builder-admin/src`); `storefront/components/Footer.tsx`'s literal demo links listed as Global keys with that reason (review N5). Green after T032.
  - *PR-2:* green: 9 offenders before T032, none after. It also flags string literals `'/c/<key>'`; `Footer.tsx` is listed as an exception.
- [x] T034 [P] [US2] Storefront acceptance test `SF/test/catalog/category-two-akcesoria.test.ts` (mocked API): two categories with different keys after the upgrade are both reachable; the tree no longer decides which one a key shows.
  - *PR-2:* green (`category-two-akcesoria.test.tsx`).
- [x] T035 [P] [US1] Off-state tests: `BT/integration/catalog/category-url-keys-off-state.test.ts` — `seo` off ⇒ resolve 307/308 unchanged; `megamenu` off ⇒ a key write succeeds and no menu revalidation is posted; `search` off ⇒ `filter[category]` by Global key still narrows; **ruling OQ-5 condition 5**: a legacy spelling answers the same 308 with `url_redirects` absent, installed-and-off and on, and with `seo` off and on.
  - *PR-2 (partial):* green, except two `url_redirects` cases that cannot be written yet. The module does not exist on this branch, so only "absent" is tested; "installed-and-off" and "on" belong to PR-5 (T054).
  - *PR-2 tail:* `seo`, `megamenu` and `search` are now switched off on both axes, deactivated and platform-unavailable (7 cases). They were green when written, since they test merged code. Each assertion was checked to fail against a temporary break that was then reverted: the resolve skipping the legacy step (seo-off and `url_redirects`-absent cases red), an ungated megamenu listener (megamenu cases red), and `filter[category]` ignored while `search` is off (search cases red). The two `url_redirects` cases remain T054's, as recorded there.
- [x] T036 [P] [US1] Perf bench `BT/perf/catalog/category-url-key-resolve.bench.ts`: 20 000 categories × 5 channels × 4 languages; resolve p95 < 20 ms; tree payload growth ≤ 25 % (SC-003, amended from 15 % on 2026-12-18).
  - *PR-2:* the bench is written and run. Resolve p95 = 5.58 ms (p50 3.31 ms; service alone 3.11 ms p95) on 20 000 categories and 125 000 key rows: green. The tree growth is 43.1 % (4 543 909 vs 3 175 988 bytes), so the ≤ 15 % gate is red. The gate cannot be met while every node carries both `urlKey` and `path` (≈ 2 × key + 25 bytes on a ≈ 150-byte node), so it needs a ruling on SC-003.
  - *PR-2 rework (owner ruling, 2026-12-18):* `path` is dropped from the wire, so a node carries only `urlKey`. Re-run: resolve p95 = 6.28 ms (p50 3.36 ms), tree growth 21.2 % (3 849 947 vs 3 175 988 bytes). SC-003 is amended to ≤ 25 %, and the bench asserts that bound: green.
- [x] T037 [US1] Acceptance `BT/integration/catalog/category-url-keys-emitters.test.ts` over the SC-001/SC-002 fixture: before/after upgrade the category URLs of the tree, the menu and the backend sitemap show the same categories; with narrower keys 100 % of URLs use the effective key; **after the upgrade (review S2)**: once catalog has booted and the announce job has run (T069), search documents of the renamed categories' subtrees carry the new `categorySlugs`, megamenu's cached menus for every channel are gone from Redis and rebuild with new links, the seo sitemaps are stale and regenerate with new URLs, and a respelled slug's old URL answers 308 (SC-001 as narrowed: ties excluded and listed); **explicitly (re-review N-D, ruling OQ-5 condition 4)**: no recorded old spelling appears in either sitemap, any canonical, any hreflang alternate or `x-default`, before or after the announce job.
  - *PR-2 (partial):* green otherwise. Search documents could not be asserted: there is no Meilisearch in the local run. The test asserts the `category.updated.v1` announcement that search re-indexes on, plus the menu, sitemap and 308 outcomes.
  - *PR-2 tail:* a second `describe` runs over the SC-001/SC-002 fixture: 2 000 categories on 3 channels × 3 languages (`pl-PL`, `en-US`, `de-DE`). It has two duplicate pairs with distinct sort orders, one under a respelled parent (N3), plus a tie pair and three slugs outside the grammar, and puts narrower keys on 30 % of the categories. The fixture is seeded on the previous migration's schema and upgraded by the migration's own `up()`. Assertions:
    - Before and after the upgrade, the tree, the menu and the backend sitemap name the same categories.
    - Every URL from before the upgrade shows the same category after it. A respelled slug's old URL reaches its category through one 308.
    - The only URLs added are the renamed categories' new ones, and the only URLs gone are the respelled slugs' old ones. The tie is flagged and listed.
    - The announce job sends `category.updated.v1` for the five topmost renamed categories and `category.url_keys.updated.v1` for the N3 child.
    - Search documents carry the new `categorySlugs` in every channel's Meilisearch index, the N3 child's product included. Every cached menu is gone from Redis, and every cached sitemap is stamped stale.
    - No recorded spelling appears in either sitemap (served or freshly generated), the tree, a menu, a canonical, an alternate or `x-default`.
    - With narrower keys set, all 53 991 emitted URLs (9 × (2 000 + 2 000 + 1 999)) use the effective key. Each narrowed category's page head is on effective keys.

    The harness pins `staleAfterMs: 0`, so a served sitemap is always regenerated. Both `describe`s therefore assert the stale stamp `markAllStale` writes, not a regeneration. The file joins the serial project because it uses Meilisearch.

    The tests were green when written. Each one was checked against a temporary break that was then reverted: search ignoring `category.updated.v1`, the sitemap, tree or megamenu ignoring narrower keys, megamenu or seo not reacting to `category.updated.v1`, the resolve without its legacy step, and the migration never setting `tie`.

    The served sitemap before the announce job is the document cached before the upgrade, which is the stale cache the announcement exists to mark. The "before the announce job" half of the no-spelling check is therefore asserted on a freshly generated sitemap and the resolve's paths.
- [x] T070 [P] [US1] Failing `BT/integration/catalog/category-legacy-spellings-not-emitted.test.ts` and `SF/test/catalog/category-legacy-spellings-not-emitted.test.ts` (ruling OQ-5 condition 4): on a fixture with recorded legacy spellings, none appears in the backend sitemap of any channel, the storefront sitemap, any category page's canonical, hreflang alternates or `x-default` (also when the page was reached through the legacy 308), the megamenu, or the tree's `urlKey`. Green with T026–T032.
  - *PR-2:* green. The backend half passed as soon as it was written: no emitter has ever composed from a recorded spelling, so it guards against a regression. The storefront half was red until T030–T032.
- [x] T038 PR-2 verification: as T023, plus `pnpm --filter storefront run test`, `pnpm --filter @endora-commerce/cms-components run test`, `check:storefront-indexability`, `pnpm --filter storefront run build`; grep `BT/**` and `SF/test/**` for `findCategory` (removed).
  - *PR-2 status:* run on 2026-12-18; every check is green except the items listed here. `build`, `typecheck`, `lint` and the vitest suites of contracts (4 115), mod-catalog (850), mod-seo (273), mod-megamenu (49) and cms-components (2 641) all pass. Storefront: 4 574 tests and `next build` pass. Backend: `typecheck` and `lint` pass, and catalog, megamenu and seo contract and integration tests plus `contract/http` and OpenAPI pass (288 files, 1 946 tests). `check:storefront-indexability`, `check:naming`, `check:language`, `check:error-translations` and `check:docs-translations` pass. `composer:generate` and `manifests:generate` produce no diff. `findCategory` is gone. Open items:
    - `check:release-intent --since origin/integration/214-category-url-keys` reports three `contract-changed-without-deprecation` findings, all inherited from PR-1: `BulkImportReport.warnings` gained `url_key_shadows_redirect`, which widens the returns of `catalogBulkImportPort.importCategories`, `catalogBulkImportPort.importProducts` and `inventoryStockImportPort.importStockLevels`. Its release-intent half reports 0 violations.
    - `test:unit:fast` had 6 failures in 5 files. One was this PR's bench weight, which is now fixed. The other four files pass when run alone (479 tests).
    - T036's tree-growth gate was red at 43.1 %; resolved by the PR-2 rework (path dropped, SC-003 amended to ≤ 25 %, measured 21.2 %).
  - *PR-2 rework status (2026-12-18; owner rulings and review of #2740 M-1, M-2, L-1, L-2):* `build:packages`, and `typecheck`, `lint` and the vitest suites of contracts (4 115), mod-catalog (852), mod-seo (274), mod-megamenu (54) and cms-components (2 641) pass. Storefront: 4 580 tests, `typecheck`, `lint` and `next build` pass. Backend: `typecheck`, `lint` and `test:unit:fast` (478 files, 9 783 tests) pass; catalog, megamenu and seo contract and integration tests plus `contract/http` and the OpenAPI baseline test pass (289 files, 1 949 tests, after the seo port fake answered `listAll`). The OpenAPI baseline needs no change: it records no category response shape. `check:naming`, `check:language`, `check:error-translations` and `check:docs-translations` pass. `check:release-intent --since origin/integration/214-category-url-keys` still reports only the three inherited `contract-changed-without-deprecation` findings above.
  - *PR-2 tail status (2026-12-20, with T035 and T037 complete):* every check passes.
    - Workspace: `build:packages`; `pnpm -r run typecheck` and `pnpm -r run lint`.
    - Backend: `test:unit:fast` (479 files, 9 785 tests). The catalog, megamenu and seo contract and integration suites, `test/unit/catalog`, `contract/http` and the OpenAPI baseline test pass (305 files, 2 038 tests). T035 and T037 also pass on their own (15 tests).
    - Package suites: contracts (4 115), mod-catalog (852), mod-seo (274), mod-megamenu (54) and cms-components (2 641).
    - Storefront: 4 580 tests and `next build`. The build needs `NEXT_PUBLIC_API_BASE_URL`; the value from `storefront/.env.example` was used.
    - Checks: `check:storefront-indexability` (0 findings), `check:naming`, `check:language`, `check:module-boundary` and `check:fixture-substitution` (0 violations).
    - Generators: `composer:generate` and `manifests:generate` produce no diff.
    - `findCategory` no longer appears under `BT/**` or `SF/test/**`. The only matches are megamenu's unrelated `findCategoryReferences`.
    - `check:release-intent --since origin/integration/214-category-url-keys` reports 0 violations. The three findings above are now ruled under D-307, and this tail changes test files only, so it needs no changeset.

## Phase 5: Admin section — US4 (PR-3)

- [ ] T039 [P] [US4] Add `.changeset/2670-category-url-keys-admin.md` (`@endora-commerce/mod-catalog`: minor).
- [ ] T040 [US4] Failing `CAT/src/admin/components/CategoryUrlKeysSection.test.tsx`: collapsed by default with a count of own keys; opened, one row per channel (Channel key) and per channel language (C×L key) with `ScopedField` inherit state, effective path and source badge; "No longer applies" rows removable; edits staged into the panel's draft (no save of its own); a 409 maps `conflicts[]` to the cells, naming the holder; a 409 `CATEGORY_URL_KEY_SHADOWS_REDIRECT` (mocked) opens a confirmation naming each address and whether the rule applies always or only when not found — Cancel saves nothing, Confirm re-sends with `confirmRedirectShadows` (ruling OQ-4a); (re-review N-D) a read-only list **"Former spellings (upgrade)"**, fed by `upgradeRenames` rows with `legacyRedirect`, (`pl`: "Dawne zapisy adresu (aktualizacja)") shows each row with `legacyRedirect` — old spelling, the address it leads to now, the date — with no create or edit control, and — pending confirmation of that addition — a *Disable* action with a confirmation that calls the `POST …/disable` route (hidden without `catalog:write`); each row shows `legacyRedirectPaths`, one per channel (delta review F4; ruling OQ-5 condition 3); an `upgradeRenames` entry shows a notice *Address changed by the upgrade: old → new* with its reason, and for `tie` the warning that the storefront's order was undefined, naming the other category (ruling OQ-1, review S1); read-only without `catalog:write`; keyboard and screen-reader labels (axe clean, the saved-views precedent); Polish labels.
- [ ] T041 [US4] Implement `CAT/src/admin/components/CategoryUrlKeysSection.tsx` and mount it in `CAT/src/admin/pages/CategoriesTree.tsx`' edit panel (relabel the slug field "URL key"; the confirmation uses the admin-kit dialog primitive the panel already uses for destructive confirmations; the panel's dirty count includes key edits; the one save sends `channelUrlKeys` with the `PATCH`; create sends them with the `POST`); strings in `CAT/i18n/{en,pl}.json`. T040 green.
- [ ] T042 [P] [US4] Ask `endora-commerce-designer` for a UX audit of the section against `.claude/skills/ux-laws/SKILL.md` (states: loading, empty, error, read-only, conflict) and fold its findings in before merge.
- [ ] T043 PR-3 verification: `pnpm --filter admin run typecheck`, `lint`, the admin tests of `mod-catalog`, `check:language`, the i18n ledger check (no hard-coded literal).

## Phase 6: Categories file — US5 (PR-4)

- [ ] T044 [P] [US5] Add `.changeset/2670-category-url-keys-csv.md` (`@endora-commerce/mod-import-export`, `@endora-commerce/mod-catalog`: minor).
- [ ] T045 [US5] Failing `IE/src/backend/services/adapters/categories.adapter.test.ts` additions: export header gains `urlKey@<code>` and `urlKey@<code>/<lang>` in the documented order with own keys only; import parses them with the products grammar; unknown channel / language not offered / duplicate column ⇒ file error; `slug` and `urlKey` headers together ⇒ the whole file refused, nothing written; `INHERIT`, empty, `NULL` cells per `contracts/csv-format.md`; `urlKey` alone is the Global column; rows carry `id` when present; **the export header starts with `id` and every exported row carries the category's id** — today's `exportHeader` already writes it, untested (research R-12), so this pins it.
- [ ] T046 [US5] Failing `BT/integration/import_export/categories-url-keys.test.ts`: a taken scoped key ⇒ `fieldErrors` entry, rest applied, `imported` > 0; a row with `id` and a new `slug` renames the Global key; an unknown `id` ⇒ row error; export → import unchanged ⇒ every row matched by `id` (not by slug path), no key written, no key audit, no event; a taken Global key on create ⇒ row error, nothing applied; > 1 000 new keys ⇒ `limit_reached`; one `catalog.categories.import` audit entry with key counts; `category.url_keys.updated.v1` once per touched category; round trip cell-identical (SC-006, 5 000 rows < 30 s).
- [ ] T047 [US5] Implement the adapter in `IE/src/backend/services/adapters/categories.adapter.ts` (reuse the grammar helpers of `products-csv-grammar.ts` — export them if needed) and the import side in `CAT/src/backend/services/catalog-bulk-import.service.ts` (id identity, keys through the writer in integration mode inside the one Command). T045, T046 green.
- [ ] T048 [P] [US5] Docs fragment in `IE/docs/import_export.md` (the categories file's new columns and identity rule), English.
- [ ] T049 PR-4 verification: as T023 for `mod-import-export` and `mod-catalog`.

## Phase 7: Former keys through spec 213 — US6 (PR-5)

Spec 213 (at `c128a4ab28`) **observes** address changes; 214 emits no move event. Precondition: spec
213's integration MR (`integration/213-url-redirects`, carrying its catalog address sources and
213 PR-7's automatic redirects) on `master`, with the edits of `contracts/ports-and-events.md` §7
(items 1–6 and 9); rebase `integration/214-category-url-keys` onto that `master` first. If 213 landed its category source
against Global keys only, this phase switches it to 214's functions; if 214 PR-1 landed first, 213
builds on them and this phase only verifies.

- [ ] T050 [P] [US6] Add `.changeset/2670-category-url-keys-redirects.md` (`@endora-commerce/mod-catalog`: minor — new `degrades-without` edge and redirect-shadow warnings; `storefront`: none — not published).
- [ ] T051 [US6] Failing additions to `CAT/src/backend/services/url-address-sources.test.ts` (213's file): the `category` source lists `category.updated.v1` **and** `category.url_keys.updated.v1` (plus `category.created.v1`, `category.deleted.v1`) in `changeEvents`; `tracksMoves: true`; `compileAddresses` = `categoryStorefrontPaths` with `visibility: 'public'`, inactive ⇒ absent; `classifyPaths` = `classifyCategoryPaths` (`live`, never `former`); `addressesOf`/`listAddresses` one `TrackedAddress` per (category, channel, language) with the effective path; `formerAddresses` empty; `resolveKeys` accepts a bare Global key and the slug path.
- [ ] T052 [US6] Wire the `category` source in `CAT/src/backend/services/url-address-sources.ts` to the three functions of T015; JSDoc: "spec 214 chose spec 213's observed rules over reserved former keys (214 research R-5); `tracksMoves: true`". T051 green.
- [ ] T053 [US6] Failing `SF/test/catalog/category-not-found-order.test.ts`: in `SF/app/(catalog)/c/[slug]/page.tsx` `notFoundOrRedirect` is reached **only** after the category resolve answered 404 — never for a served key, a 308 or a 307; then make it so (213's T052a replaced `notFound()`; this asserts the order).
- [ ] T054 [US6] Failing then green `BT/integration/url_redirects/category-url-key-moves.test.ts` (with `url_redirects` installed): a Channel × language key change ⇒ an automatic rule from `/en/c/drills` (en) to the category within 60 s, driven by `category.url_keys.updated.v1` alone (no `category.updated.v1` emitted); the same with the event dropped ⇒ rule after the next periodic reconcile; a Global key overridden at en by a new C×L key ⇒ `/en/c/<global>` is classified live, so no automatic rule fires and 214's own 308 answers; `a → b → c` ⇒ two rules, both to the category, each one hop; a former key taken by another category ⇒ that category served; `url_redirects` off during a change ⇒ no rule, none after re-enable (baseline), former key 404 unless still current (SC-007, 213 Story 4 scenario 6); **with 213 installed when 214's upgrade runs (review N4)**: a renamed duplicate yields a dormant `if_not_found` rule from its old path (the kept category is live there, so it never fires); a respelled slug yields an `if_not_found` rule from its old path to the same category the legacy 308 names — 213's map answers first, to the same place; **case (ruling OQ-5 condition 2)**: under 213's case-insensitive default the automatic rule for `/c/Akcesoria` is stored as `/c/akcesoria`, which is live, so it is compiled out and the request reaches 214's resolve, whose exact legacy lookup answers; with `url_redirects.case_sensitive` on, the rule answers first — both to the same category, one hop.
  - *T035 remainder (from PR-2):* ruling OQ-5 condition 5's two `url_redirects` cases — a legacy spelling answers the same 308 with `url_redirects` **installed-and-off** and with it **on** — are written here, in `BT/integration/catalog/category-url-keys-off-state.test.ts`, once the module exists on the branch. PR-2 tested only "absent".
- [ ] T061 [US6] Release-gate test `BT/unit/catalog/category-url-keys-release-gate.test.ts` (ruling OQ-4b, plan § *Release gate*; the `rulesAtSources` amendment is issue #2682): over the composed manifests and the address-source registry, assert the `url_redirects` manifest exists, catalog's `category` source has `tracksMoves: true` and lists `category.url_keys.updated.v1` in `changeEvents`, and `urlRedirectRuleReadPort` (from `@endora-commerce/contracts`) declares `rulesAtSources`; and that `BT/unit/catalog/category-url-key-writer-ownership.test.ts` names no exception for `catalog-bulk-import.service.ts` (PR-4, plan § *Release gate* part 3). A unit test because D-198 keeps contract/integration suites off merge requests. Written first, seen failing on the integration branch before the rebase onto 213 (record the failure in the PR description), green after T052 and T064.
  - *Coordinator ruling, 2026-12-18:* T061 ships with spec 213's T041b in the MR right after 214's integration MR (step 3 of the merge order in Phase 9, T062), not on the integration branch; no release is cut until 213's MR, 214's MR and that MR are all on `master`.
- [ ] T063 [US4] Failing `CAT/src/backend/services/category-redirect-shadows.test.ts` (ruling OQ-4a, research R-19; needs issue #2682's `rulesAtSources` on 213's port): `findRedirectShadows` with `effectiveState.isPresent('url_redirects')` false ⇒ the port is **not resolved** and `[]` is returned; true ⇒ one `rulesAtSources` call per channel with only the addresses the write makes newly live (an unchanged key is not asked about) and `exceptTarget = { entityType: 'category', entityId }`; a rule on all channels and a language-neutral rule are reported; a rejected call propagates (no `catch`). Plus a manifest test: catalog declares `{ moduleId: 'url_redirects', name: 'urlRedirectRuleReadPort', kind: 'degrades-without', whenAbsent }`.
- [ ] T064 [US4] Implement `CAT/src/backend/services/category-redirect-shadows.ts` and the manifest's `nonBindingDependencies` entry; run `manifests:generate`. `check:port-catches`, `check:entry-presence` and `check:module-boundary` green. T063 green.
- [ ] T065 [US4] Failing contract test `BT/contract/catalog/category-url-keys-shadows.test.ts` (with `url_redirects` installed): `PATCH` with a Channel × language key equal to an enabled rule's source on that channel ⇒ `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` with `details.shadows[]` (`channelId`, `languageCode`, `key`, `path`, `ruleId`, `applies`), nothing written; the same with `confirmRedirectShadows: [key]` ⇒ 200, one audit entry with `after.confirmedRedirectShadows`; a disabled rule, a rule on another channel, a rule targeting this category ⇒ no 409; `POST` the same; Polish message. **Off-state**: `url_redirects` deactivated ⇒ the same `PATCH` without confirmation ⇒ 200, no 409, no port resolution (spy on the container).
- [ ] T066 [US5] Failing additions: `catalog-category-command-port.test.ts` — `setUrlKeys` over a rule's source writes the key and returns `warnings[{ kind: 'shadows_redirect', ruleId, applies }]`, none with `url_redirects` off; `BT/integration/import_export/categories-url-keys.test.ts` — a cell over a rule's source is written and the report carries `warnings[{ kind: 'url_key_shadows_redirect', index, column, key, ruleIds }]`, one `rulesAtSources` call per channel for the file, none with `url_redirects` off.
- [ ] T067 [US4] Call `findRedirectShadows` before the Command in the admin create/update path (`category-admin.service.ts`: 409 unless every shadowed key is in `confirmRedirectShadows`; record them in the Command's `after`), in `setUrlKeys` and in `catalog-bulk-import.service.ts` (warnings). T065, T066 green; T040's dialog now reachable end to end.
- [ ] T055 PR-5 verification: as T023, plus T061, the `url_redirects` integration suite's category cases, `check:port-catches`, the off-state tests of T065/T066 and the storefront suite.

## Phase 8: Documentation and upgrade note (PR-6)

- [ ] T056 [P] Complete `CAT/docs/catalog/url-keys-and-redirects.md` (rename the page's scope to products **and categories**: key model, uniqueness, resolution and its 307/308, the admin section, the file columns, the port, how a former key is kept through URL redirects and what happens with it off; **the legacy-spelling 308, named as the one category redirect catalog owns** — where it comes from, that it leads to the current effective address, that it works with URL redirects and SEO on or off, that the stored spelling is matched exactly, that URL redirects' middleware runs first and the category resolve second, and how to switch one off in the editor (ruling OQ-5)), `CAT/docs/catalog.md` (one paragraph + link), `CAT/docs/catalog/category-server-side-writes.md` (`setUrlKeys`, integration mode).
- [ ] T057 [P] Polish: update the matching cache entries and materialised files under `docs/i18n/pl/` for every page touched in T022, T048, T056; run `pnpm --filter backend run check:docs-translations`.
- [ ] T058 Upgrade note in `docs/docs/upgrading-an-instance/0.116.0.md` (or the page of the release then open) + Polish copy: marked **Breaking**. **Data** (new tables; duplicate live slugs renamed — the rule, and that a renamed duplicate was **unreachable before** (`/c/<slug>` showed the other one), so no live address changes; slugs outside the key grammar respelled with their old spelling answering a 308 on every channel and language, with or without URL redirects; **ties**: where siblings share a `sort_order` the storefront's order was undefined, so set distinct `sort_order` values before upgrading; the read-only pre-upgrade queries of data-model.md §5b (grammar, duplicates and ties) and the post-upgrade query on `category_upgrade_slug_renames`, the migration's NOTICE lines, and the notice on each changed category's panel; search, menus and sitemaps catch up automatically at the first boot — run `pnpm --filter backend run search:reindex` only if `search` was off during the upgrade); **Operators** (per-channel/language keys, where to edit them; a key change leaves a redirect only while URL redirects is on; a new key over a redirect rule's address asks for confirmation); **API clients and integrations** (Global key now unique among all live categories — `409 CATEGORY_SLUG_TAKEN` where per-parent duplicates used to be accepted; new field `urlKey` (required; links built with `categoryLogicalPath`); new endpoints and codes; `slug` unchanged); **Storefronts** (adopt `GET …/categories/resolve/:key`, render by id, emit `categoryLogicalPath(urlKey)`; an unchanged custom storefront keeps working on Global keys, with one 308 where a narrower key exists); **Module authors** (`effectiveUrlKeys`, `setUrlKeys`, `category.url_keys.updated.v1`).
- [ ] T059 [P] Run `quickstart.md` end to end on a local stack; fix every divergence in docs or code.
- [ ] T060 Final checks: `pnpm run build:packages`; `pnpm -r run typecheck`; `pnpm -r run lint`; `pnpm --filter backend run test:unit:fast`; `pnpm --filter '!backend' run test`; targeted contract/integration suites of `catalog`, `import_export`, `seo`, `megamenu`, `url_redirects`; `pnpm run check:naming && pnpm run check:language`; `check:module-docs`; grep `BT/**` for every removed or renamed path (`findCategory`, `categories_parent_slug_unique`); generators produce no diff; `pnpm changeset:status` lists the expected packages.

---

## Phase 9: Integration merge request (ruling OQ-4b)

- [ ] T062 Open the one MR `integration/214-category-url-keys` → `master` only when: `git fetch origin && git merge-base --is-ancestor <213 integration merge commit> origin/master` exits 0 (state the commit in the MR description); **PR-4 is merged into the integration branch** (T047: the categories file writes keys through the one writer, and the writer-ownership exception for `catalog-bulk-import.service.ts` is removed — review of PR #2719, item 5); **issue #2741 is merged into `master`** (Fastify `maxParamLength` raised so 160-character keys reach named-parameter routes; plan.md § *Release gate*, part 4) and the category resolve route is back on `GET …/resolve/:key` rather than the wildcard; the integration branch is rebased onto that `master`; no open release PR holds 214's changesets without 213's (213's ship in the same or an earlier release); the nightly `backend-suite.yml` run on `master` after the merge is checked for the T054/T065 suites (D-198). Put this checklist in the MR description; the reviewer ticks it.
  - *Coordinator ruling, 2026-12-18 — merge order and release hold:* (1) spec 213's integration MR merges into `master` **without** its T041b (the category address source); (2) then this MR; (3) then 213's T041b **together with** 214's T061, in the MR right after this one. **No release is cut until all three are on `master`.** T061 is therefore not a precondition of this MR (it replaces the former "T061 is green in `quality`" item); the MR of step 3 runs it green in `quality`, and the release hold, stated in this MR's description, keeps 214 out of any release until then.

## Dependencies

- Phase 1 → 2 → 3 (PR-1). PR-2 (Phase 4) needs PR-1 and ships in the same release.
- PR-3 (Phase 5) and PR-4 (Phase 6) need PR-1; independent of each other and of PR-2.
- PR-5 (Phase 7) needs PR-1, PR-2 and spec 213's integration MR on `master`; T063 – T067 need 213's published `urlRedirectRuleReadPort.rulesAtSources` (issue #2682, `ports-and-events.md` §7 item 9).
- Phase 9 (T062) last: every PR and the release gate. Merge order (coordinator ruling, 2026-12-18): 213's integration MR without T041b → 214's integration MR → 213's T041b with 214's T061; no release until all three are on `master`.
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
| FR-028 | T007, T008, T009, T018, T040, T058 |
| FR-029 | T007, T008, T040, T058 |
| FR-030 | T025, T026, T035, T037, T040, T041, T054, T056, T070, T071, T072 |
| FR-031 | T037, T068, T069 |
| FR-032 | T040, T063, T064, T065, T066, T067 |
| FR-033 | T061, T062 |
| FR-034 | T022, T048, T056, T057, T058 |

## Ruling traceability

Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override (spec.md § *Rulings*).

| Ruling | Tasks |
| --- | --- |
| OQ-1 — duplicate slugs renamed `<parent>-<slug>`, the shown one keeps it; every rename recorded; delivered breaking | T002, T007, T008, T009, T018, T040, T041, T058 |
| OQ-2 — keys on every channel, no membership check; alignment is issue #2680, not 214 | T011, T015, T018, T020, T051 (and spec 213's category source, `ports-and-events.md` §7 item 2) |
| OQ-3 — file rows matched by `id`; `urlKey` alias of `slug`; both refused as a whole; export writes `id` | T045, T046, T047 |
| OQ-4 — former keys through spec 213's observed rules, no reservation | T051, T052, T054, T058 |
| OQ-4a — warn (admin: confirm; file and port: warn) when a key shadows a redirect rule, through an optional port | T003, T006, T040, T041, T063, T064, T065, T066, T067 |
| OQ-4b — 214 not in a release before 213's automatic redirects | T061, T062 (plan § *Release gate*) |
| OQ-5 — catalog-owned legacy-spelling 308, allowed with conditions | T007, T025, T026, T037, T058 |
| OQ-5 (1) target = effective key at (C, L), no chain | T025 |
| OQ-5 (2) exact stored spelling; 213 first, resolve second | T025, T054, T056 |
| OQ-5 (3) read-only "Former spellings (upgrade)" | T040, T041 |
| Addition pending confirmation — `category.former_spelling.disable` (delta review F1) | T040, T041, T071, T072 |
| OQ-5 (4) never in a sitemap, hreflang or canonical | T070 |
| OQ-5 (5) independent of `url_redirects` and `seo`; documented as the one catalog-owned category redirect | T035, T056 |
| OQ-5 (6) tie case with its deterministic winner | T007 (q) |

## Review traceability (review of `819af306ad`)

| Item | Resolution | Tasks |
| --- | --- | --- |
| B1 — slugs outside the grammar | research R-8 steps 2–5, R-21; data-model §5, §5a, §5b; FR-029, FR-030 | T007, T008, T025, T026, T037, T058 |
| S1 — tie-break vs the storefront's order | `tie` flag, panel notice, pre-upgrade tie query, SC-001 narrowed | T007, T018, T040, T058 |
| S2 — search and menus stale after the upgrade | boot announcer, research R-22; FR-031 | T068, T069, T037, T058 |
| S3 — `rulesAtSources` owner | issue #2682 | T061, T063, `ports-and-events.md` §7 item 9 |
| S4 — `applies` values | 213's `always` \| `if_not_found` everywhere | T063, T065, T066 |
| S5 — resolve cache key | `?channel=&language=` on the resolve URL, mismatch 400 | T025, T030 |
| S6 — 213 head | §7 re-based on `c128a4ab28`; items 1–8 adopted, 9 open | — |
| S7 — XIII exception | plan.md § *Complexity Tracking* | T016 |
| N1 — case variants | 308 to the canonical spelling | T025 |
| N2 — dropped languages | never resolve | T025 |
| N3 — parent renamed in the same pass | parent's final slug | T007 |
| N4 — 213 rules from the upgrade's renames | expected, dormant or agreeing | T054 |
| N5 — hard-coded `/c/` emitters | named guard exceptions | T033 |
| N-A — language tag through `resolveScopeLanguage` | research R-4, storefront-api §2 | T025, T026 |
| N-B — `up → down → up`; NOTICE mechanics | `if not exists`, closing `do` block | T007 (v), T008 |
| N-C — bounded announcement | chunked BullMQ job, research R-22 | T068, T069 |
| N-D — former spellings list, legacy tie winner, explicit emitter assertion | | T040, T007 (p), T037, T070 |
| F1 — disable, not remove; revert record; undo emits | research R-21 point 3, admin-api §3a, pending confirmation | T040, T071, T072 |
| F2 — fixed `jobId` vs retained failures | `attempts` + backoff, `removeOnFail` | T068 |
| F3 — search does not self-heal | at-least-once claim/emit/confirm, research R-22 | T068 |
| F4 — which channel `legacyRedirectPath` describes | `legacyRedirectPaths`, one per channel | T040 |
| N-E — one cache entry per junk key | plan.md § *Risks*, accepted | — |
| N6 — FR order | FR-028 – FR-034 renumbered in order | — |
