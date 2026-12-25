---
description: "Task list for feature 218 — filter landing pages"
---

# Tasks: Filter landing pages — indexable filter combinations per sales channel and language

**Input**: `specs/218-filter-landing-pages/` — `plan.md`, `spec.md`, `research.md` (R-1 – R-19),
`data-model.md`, `contracts/` (`admin-api.md`, `storefront-api.md`, `sources-and-events.md`,
`csv-format.md`, `seo-listing-robots.md`), `quickstart.md`.
**Measured against**: `origin/master` `84b4071b9e`; spec 217 at `origin/feat/217-sitemap-index`
`0da348f93c` (in review — `plan.md` § *Cross-spec findings* lists what Phase 7 takes from it).

**Tests**: required — Constitution III (TDD, NN). In every phase a test task comes **before** the
implementation task it proves and must be seen **failing** first. Each PR ends with its own
verification task (typecheck, lint, targeted tests, `pnpm --filter '!backend' run test` for touched
packages).

**Owner rulings**: OQ-1 – OQ-10, recorded 2026-12-17 (spec.md § *Owner rulings*). A task that
implements a ruling keeps its `[OQ-n]` tag — `[R-A]` / `[R-B]` / `[R-C]` for the later rulings on
the listing robots rules — for traceability; none is blocked. The index at the end
lists them.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 landing page served, US2 link consolidation, US3 other states
  out of the index — the SEO module's rule, US4 sitemap, US5 admin, US6 automatic redirects, US7 file,
  US8 off-state)
- Paths: `CON/` = `packages/contracts/src/`, `FLP/` = `packages/modules/filter_landing_pages/`,
  `CAT/` = `packages/modules/catalog/`, `CMS/` = `packages/modules/cms/`, `SEO/` = `packages/modules/seo/`,
  `IE/` = `packages/modules/import_export/`, `SF/` = `storefront/`, `BT/` = `backend/test/`

## Shipping: phases → pull requests

| PR | Phases | Ships | Depends on | Target |
| --- | --- | --- | --- | --- |
| **PR-1** contracts + module core | 1, 2 | contracts, catalog port method, module, migrations, writer, Commands, admin API, off-state (API) | — | integration |
| **PR-2** storefront API | 3 | index, storefront endpoints, change event, category subscribers, revalidation | PR-1 | integration |
| **PR-3** admin UI | 4 | list, editor, content zone (+ `cms`), palette, nav, i18n | PR-1 (PR-2) | integration |
| **PR-9** listing robots policy | 11 | `seo` setting `seo.noindex_filtered_listings`, robots-policy `listings` member, contract schema + helpers, storefront header + `listingNoindex` on `/c/<key>` and `/catalog` (threshold; route-declared `/catalog?q=…` `noindex`), `seo` description, docs, upgrade note (breaking; `/search` cited to 217) | — (independent of every other PR) | integration |
| **PR-4** reference storefront | 5 | landing route, redirect, links, bare canonical, route table, benches | PR-2; spec 214 merged | integration |
| **PR-8** docs (core) | 6 | module page EN + PL, upgrade note EN + PL (landing sections) | PR-1 – PR-4 | integration |
| **PR-5** sitemap source | 7 | `landing` source on 217's relay, own subscribers | core merged; spec 217's registry merged (its PR-1 + PR-2) | master |
| **PR-6** automatic redirects | 8 | address source incl. `changedIds`, redirect-shadow warning | core merged; spec 213 PR-2 + PR-7 and the #2682 amendment | master |
| **PR-7** import/export | 9 | ports, adapter, dry run | core merged | master |

- [x] T000 Create `integration/218-filter-landing-pages` from `origin/master`; PR-1 – PR-4, PR-8 and
  PR-9 target it; it is rebased on `master` between PRs; the backend suite (`backend-suite.yml`,
  `workflow_dispatch`) runs on it before the single merge request into `master` (D-198). PR-9 rides
  this branch because ruling OQ-2 ships the breaking robots change with this release's upgrade note;
  it does not depend on any landing-page task.

---

## Phase 1: Setup (PR-1)

- [x] T001 Create the module package `FLP/` (`package.json` as `@endora-commerce/mod-filter-landing-pages`
  with `endora.id: 'filter_landing_pages'`, `tsconfig.json`, `README.md`, `src/manifest.ts` stub,
  `src/backend/index.ts` stub, `i18n/{en,pl}.json` empty flat maps, `docs/filter-landing-pages.md`
  stub **and its Polish counterpart** — cache entry and materialised file under `docs/i18n/pl/`,
  `check:docs-translations` green (review S4: no English-only page ever lands)); follow `specs/conventions/building-packages.md` `[OQ-7]`.
- [x] T002 [P] Changeset `.changeset/2668-filter-landing-pages.md` (`@endora-commerce/mod-filter-landing-pages`
  and `@endora-commerce/contracts`: minor; `@endora-commerce/mod-catalog`: minor) per
  `specs/conventions/release-intent.md`.

## Phase 2: Foundational (PR-1) — blocks every story

- [x] T003 [P] Failing `CON/filter-landing-pages.test.ts` over `CON/filter-landing-pages.vectors.ts`:
  `canonicalLandingFilters`, `landingFilterSignature`, `parseLandingFilters` (round trip, escaping of
  `% ; | =`, order and duplicate insensitivity, malformed input), `requestLandingSignature` (price bound
  ⇒ null, > 8 values ⇒ null, empty ⇒ null) `[OQ-4]`; casing and encoding: `filter[attr.brand]=BOSCH`
  does not match a page stored with `bosch`, mixed case likewise, `%`-encoded and `+`-encoded values
  decode once and then match exactly, a double-encoded value does not (research R-3); the 214
  composition table of `contracts/storefront-api.md` §3 (permanent + temporary ⇒ temporary). (The filter count for the robots rule is `seo`'s
  — T102 — ruling OQ-2 (b).)
- [x] T004 Implement the pure helpers in `CON/filter-landing-pages.ts` (Zod-free section, exported on a
  Zod-free subpath too); T003 green.
- [x] T005 [P] Failing schema tests in `CON/filter-landing-pages.test.ts`: create/update requests (1–8
  values, ≤ 4 attributes, code grammar, title/description/heading lengths), admin page, storefront
  index and resolution unions, `filterLandingPagesChangedEventSchema`; `CON/storefront-cache-tags.test.ts`
  for `FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS`.
- [x] T006 Implement the schemas, event, `FilterLandingPageReadPort` / `FilterLandingPageCommandPort`
  interfaces, CSV row and report types, error code list, cache tags, and the admin zone
  `filter_landing_page.content.editor` + `FilterLandingPageContentEditorZoneProps` in
  `CON/admin-contributions.ts`; export from `CON/index.ts`; T005 green.
  *Done in three steps:* schemas, event, error codes and cache tags in PR-1, the zone in PR-3, the two
  port interfaces and the CSV types in PR-7 (T081): `check:port-shape` refuses a port with no
  registered container name, and `check:admin-zones` refuses a zone nothing renders.
- [x] T007 [P] Failing `CAT/src/backend/services/category-storefront-paths.test.ts` (or the read-port
  test beside it): `reachableStorefrontPaths` answers effective paths per channel language for reachable
  categories only, omits inactive / under-inactive-parent / deleted ids. *Changed in PR-5:* it always follows the
  channel's category rule (issue #2680); the option `memberOnly` is gone.
- [x] T008 Add `reachableStorefrontPaths` to `CatalogCategoryReadPort` (`CON/catalog.ts`) and implement it
  in `CAT/` over `categoryStorefrontPaths` (create `category-storefront-paths.ts` with 214's signatures if
  neither spec 214 nor spec 213 has landed it yet) and the sanctioned membership accessor; T007 green.
- [x] T009a [P] [US8] Failing `FLP/src/manifest.test.ts` `[OQ-9]` (FR-052): the manifest `description` —
  what the platform modules screen shows beside the switch — warns that switching the module off makes
  every landing page address answer "not found" and says to retire landing pages through URL redirects
  first; `module.description` in `FLP/i18n/en.json` equals it, and `FLP/i18n/pl.json` carries the Polish
  sentence (asserted to differ from the English and to name *nie znaleziono*); the manifest declares
  exactly one setting, `filter_landing_pages.enabled`, with `activation` default `true` `[OQ-10]`
  (no robots setting — ruling OQ-2 (b)). Keys as `packages/platform/src/lifecycle/module-text.ts` reads
  them.
- [x] T009 Manifest `FLP/src/manifest.ts` `[OQ-7]`: id, the T009a description, `dependencies: ['auth',
  'catalog', 'settings']`, permissions with advisory `requires`, the activation setting
  `filter_landing_pages.enabled` and `activation` default `true` `[OQ-10]`, `errorCodes`, `i18n`,
  `docs`; permission labels and `module.description` in `FLP/i18n/{en,pl}.json` `[OQ-9]`; T009a green.
- [x] T010a [P] Failing `BT/integration/filter_landing_pages/migration.test.ts`: on a fresh database
  the module's migration creates both tables of `data-model.md` §1–§2 with their columns, unique
  indexes, checks and cascade (deleting a page deletes its language rows; a duplicate code per channel,
  a duplicate signature per (channel, category) and a duplicate slug per (channel, category, language)
  are refused), and `down` removes
  them; red until T010.
- [x] T010 Scaffold the module's migration with `pnpm --filter backend run migration:new` and write the
  two tables of `data-model.md` §1–§2 (indexes, checks, cascade) `[OQ-1]`; T010a green; entities
  `filter-landing-page.entity.ts`, `filter-landing-page-language.entity.ts` (`@GlobalEntity()`); the
  tenancy classification entry the platform requires for a new entity.
- [x] T011 [P] Failing `FLP/src/backend/services/landing-page-writer.test.ts`: slug normalisation and
  grammar, uniqueness per (channel, category, language) `[OQ-1]`, code uniqueness, duplicate filter set
  (409 naming the holder), attribute filterable + value-based + option exists `[OQ-4]`, language offered
  by the channel, category exists, 20 000 limit, Page Builder size limit, channel and category immutable
  on update, `languages` as the complete set.
- [x] T012 Implement `landing-page-writer.ts` and `landing-page-validity.ts` (attribute checks through
  `catalogAttributeReadPort`); T011 green.
- [x] T013 [P] Failing `FLP/src/backend/commands/filter-landing-page.commands.test.ts`: create / update /
  delete are one Command each with before/after values, Page Builder documents recorded as
  `{ bytes, sha256 }` (`specs/conventions/audit-state.md`), `changedFields` naming them;
  `expectedVersion` conflict.
- [x] T014 Implement the Commands (`FLP/src/backend/commands/filter-landing-page.commands.ts`); T013 green.
- [x] T015 [P] [US5] Failing `BT/contract/filter_landing_pages/admin-api.test.ts`: every route of
  `contracts/admin-api.md` §2 with its gate (`401`/`403` before validation), list filters and states,
  `409`/`422` codes with holder details, `428 …_REDIRECT_CONFIRMATION_REQUIRED` shape (no rules while
  URL redirects is absent), `validate` (paths per language, refusals, `matchingProducts` per language through
  `catalogProductFilterPort.countSellable` with `scope: { channelId, languageTag }` over the subtree ∩
  channel membership, each marked `approximate: true`, beside the category's own count;
  `LANDING_NO_MATCHING_PRODUCTS` when a language's count is 0 and `LANDING_DUPLICATES_CATEGORY` when it
  equals the category's own count — warnings, never refusals; FR-041, research R-11),
  `filterable-attributes` (value-based types only, labels in the requested language).
  *Partly done in PR-1:* everything except the `428` confirmation and its redirect warning, which
  need `url_redirects`' rules-at-sources read (PR-6).
- [x] T016 Implement `FLP/src/backend/routes.admin.ts` and the composition in `FLP/src/backend/index.ts`
  (`ctx.routes`, `ctx.di`, `lazyPort` for catalog ports); T015 green.
- [x] T017 [P] [US8] Failing `BT/contract/filter_landing_pages/off-state.test.ts` (API half): module off ⇒
  every admin and storefront route answers `503 MODULE_DISABLED`; settings not editable; back on ⇒
  data intact.
- [x] T018 Make T017 green (registration through `defineModuleRoutes`, nothing per handler).
- [x] T019 Regenerate (`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`) and
  commit; run `permission-inventory.test.ts`, `registered-bundles-shape.test.ts`, `check:naming`,
  `check:language`, `check:port-dependencies`, `check:module-boundary`; PR-1 verification.

## Phase 3: Storefront API (PR-2) — US1, US2, US3 backend

- [x] T020 [P] [US1] Failing `FLP/src/backend/services/landing-page-index.test.ts`: per-channel index
  (category → servable pages with paths per language on effective keys via `reachableStorefrontPaths`),
  servable rules of `data-model.md` §3, drop on `b2b:filter_landing_pages:changed`, 60 s TTL fallback;
  the emptiness record of research R-20 (one `listSellable` with `limit: 1` and the channel/language
  scope per (page, L), refreshed when missing or older than 15 minutes, at most 8 reads in flight, a
  read failure leaving the previous answer and a first failure counting as non-empty).
- [x] T021 [P] [US1] [US2] Failing `BT/contract/filter_landing_pages/storefront-api.test.ts`:
  `…/categories/:categoryId` (order, only servable in L, empty for unknown category, no robots member), `…/resolve` steps 1–4 of `contracts/storefront-api.md` §3 (case ⇒
  permanent, other-language slug ⇒ temporary, 404 cases) `[OQ-1]`, `channel` mismatch ⇒ 400,
  **channel isolation**: a page of channel A is never answered on B; unresolved channel ⇒ 404.
- [x] T022 Implement `landing-page-addresses.ts` and `landing-page-index.ts`; T020 green.
- [x] T023 Implement `FLP/src/backend/routes.storefront.ts`; T021 green.
- [x] T024 [P] [US6] Failing `FLP/src/backend/subscribers.test.ts`: `category.updated.v1`,
  `category.url_keys.updated.v1`, `category.deleted.v1` ⇒ `filter_landing_pages.changed.v1` with
  `cause: 'category'`, nothing when no landing page is affected; `category.updated.v1` on a parent ⇒ the
  landing ids of the parent **and every descendant** (fixture: deactivating a parent, re-activating it,
  and moving a child under an inactive parent each re-emit the grandchild's landing pages — review S2);
  `category.url_keys.updated.v1` ⇒ the category's own pages only; `category.deleted.v1` ⇒ its own pages
  only; more than 1 000 ids ⇒ several
  events (research R-9); every Command ⇒
  the event after commit (`cause: 'write'`); both ⇒ pub/sub publish and storefront revalidation of
  `all` + `category(id)`.
- [x] T025 Implement the subscribers (`ctx.subscribe` in `backend/index.ts`, under `enterSystemScope`),
  the event emission and `filterLandingPagesRevalidator` (`StorefrontRevalidator`); T024 green.
- [x] T026 [P] Add `filter_landing_pages.changed.v1` to the internal list of
  `CON/webhook-offered-events.test.ts`.
  *Notes on PR-2:* the resolve's `alternates` always name the version asked for (the page decides
  its own directive, FR-023); only the other versions are read in the emptiness record. A channel
  that does not resolve never reaches the routes in the composed server — the resolver answers
  `400 UNKNOWN_SALES_CHANNEL` first — so the route's own `404` is held by
  `FLP/src/backend/routes.storefront.test.ts`. A malformed `categoryId` on `…/categories/:categoryId`
  is `400 VALIDATION_FAILED`; on `…/resolve` it is `404`.
- [x] T027 PR-2 verification (incl. `check:subscribe-seam`, `check:entry-presence`).
- [x] T027a Follow-up of PR-2: the category events of one commit cost one tree read and one `changed`
  event (`BT/integration/filter_landing_pages/subscribers.test.ts` imports 30 categories); a change
  drops the emptiness records of the categories it names only; a load in flight is discarded by a drop
  of its own channel or of all, not by another channel's; a process booted with the module off listens
  on `b2b:filter_landing_pages:changed` once the module comes on.

## Phase 4: Admin UI (PR-3) — US5

- [x] T030 [P] [US5] Failing admin tests `FLP/src/admin/pages/FilterLandingPagesList.test.tsx`: columns,
  filters (channel, category, state, language missing), state badges and reasons, read-only for
  `:read`, empty state. *Note (PR-3):* the screen tests sit in
  `admin/test/modules/filter_landing_pages/` (`FilterLandingPagesList.test.tsx`,
  `FilterLandingPageEditor.test.tsx`, `off-state.test.tsx`), beside `url_redirects`' and on the admin
  project's shared session and i18n helpers, rather than in the package; the package holds the pure
  request rules (`FLP/src/admin/lib/draft.test.ts`).
- [x] T031 [P] [US5] Failing `FLP/src/admin/pages/FilterLandingPageEditor.test.tsx`: create flow
  (channel, category picker, attribute/value picker, language tabs), live `validate` (addresses,
  matching products, refusals under the field naming the holder), slug-change notice (redirect while URL
  redirects is on, else "not found"), `428` confirmation dialog naming the rules, delete confirmation
  offering a new redirect rule when URL redirects is present, unsaved-changes prompt, the content zone
  mounted per language and slot, the sentence shown when no contributor fills the zone.
  *Deferred to PR-6:* the `428` confirmation dialog — the server does not answer `428` before PR-6, so
  nothing is built for it; the `LANDING_ADDRESS_SHADOWS_REDIRECT` warning is shown as a warning. The
  automatic redirect of a changed or deleted landing address also arrives with PR-6, so the
  slug-change notice and the delete confirmation say only what is true today — the old addresses
  answer "not found" — and the delete dialog offers no redirect rule. Both sentences change in PR-6.
  The rest of T031 stands and is green, plus: the live check is sent once per settled change, without
  the Page Builder documents, and an older answer is dropped; a save refusal is placed by
  `details.field`, a Page Builder refusal (`422 PAGE_BUILDER_BLOCK_CSS_INVALID`, `404 ASSET_NOT_FOUND`)
  by its language and content area; read-only for `:read`. No undo for landing pages in this release.
- [x] T032 Implement `FilterLandingPagesList.tsx` (admin-kit data table, saved views); T030 green.
  *Saved views deferred:* they need a store, routes and contract schemas `contracts/admin-api.md` does
  not declare; the list keeps its filters and search in its address instead, as `url_redirects` does,
  and hands it to the editor as `?returnTo=`.
- [x] T033 Implement `FilterLandingPageEditor.tsx` (kit fields, `ContentLanguageTabs`, `AdminZone`
  `filter_landing_page.content.editor`, saves once per `specs/conventions/module-admin-surfaces.md`
  § Zone-panel editors) `[OQ-6]`; T031 green. *Note (PR-3):* the server's live check reads the category
  subtree once per request and the category-wide count once per counted language (held by
  `FLP/src/backend/services/landing-page-admin.service.test.ts`); a request with no offered language
  now reads no subtree at all. A save refusal now carries its input's path in `details.field`.
- [x] T034 [P] Failing then green: `CMS/src/admin/zones/FilterLandingPageContentEditor.tsx` +
  contribution in `CMS/src/admin/index.ts` (same canvas as `CategoryContentEditor`, `READ_PERMISSION`);
  `check:admin-zones` clean (rendered by this module, filled by `cms`).
- [x] T035 `FLP/src/admin/index.ts`: routes, nav entry (catalogue group), breadcrumbs; manifest actions
  `open-filter-landing-pages` and `new-filter-landing-page` with keywords and Polish `keywordsKey`; run
  `palette-coverage.test.ts`, `check:action-route-permissions`, `registered-bundles-shape.test.ts`.
  *Note (PR-3b):* neither permission advises another one: the module answers the channels and the
  categories itself (`contracts/admin-api.md` §2).
  The palette half is held by `backend/test/contract/filter_landing_pages/palette-actions.test.ts`.
- [x] T036 [P] Every admin string in `FLP/i18n/{en,pl}.json` (flat), per
  `specs/conventions/module-i18n.md`; `i18n:hardcoded` clean.
- [x] T037 [P] [US8] Failing then green: admin off-state test — no nav entry, no palette action, no
  settings group, routes absent while off; restored when on.
- [x] T038 Designer review of list and editor (`endora-commerce-designer`, `.claude/skills/ux-laws/SKILL.md`);
  fold findings. *Done (PR-3):* both blocking findings (the category and filter values linked to their
  errors — `CategorySelect` forwards `invalid`, `ariaDescribedBy` and `ariaRequired`; no canvas for an
  operator without `:write`, one sentence instead), Enter saving through an empty associated form
  outside the canvases, and the should-fix and optional findings except those below. *Deferred:* saved
  views (T032 note); category as a primary list filter (review O5); linking the holder's code in the
  `SLUG_TAKEN` and `DUPLICATE_FILTERS` messages (O7); a read-only canvas through the zone contract,
  which the category content page lacks too.
- [x] T039 PR-3 verification incl. `pnpm --filter admin run test` and the `cms` package tests.

## Phase 5: Reference storefront (PR-4) — US1, US2, US3, US8

- [X] T040 [P] Failing `SF/test/filter-landing-pages/api.test.ts`: presence absent ⇒ no call and empty
  answer; `503 MODULE_DISABLED` ⇒ empty answer; any other failure ⇒ empty for the category's list and
  thrown for the resolve (`contracts/storefront-api.md` §5); fetch tags and `revalidate: 300`.
- [X] T041 [P] [US1] Failing `SF/test/filter-landing-pages/landing-route.test.tsx`: research R-2 order; 214 redirect +
  landing ⇒ one permanent redirect to the canonical; resolve redirect ⇒ one hop; inactive / invalid /
  unreachable / missing language ⇒ 404; metadata (title, description, canonical, alternates,
  `x-default`, OG, robots "index, follow"); a version whose listing renders no product ⇒ status 200,
  robots `noindex, follow`, no canonical and no alternates, while its non-empty other-language version
  names no alternate for it (FR-023, review S1); 214 permanent + resolve temporary ⇒ one 307, both
  permanent ⇒ one 308 (research R-2 step 4); cursor ⇒ canonical first page `[OQ-3]`; heading, intro above,
  footer below; JSON-LD `BreadcrumbList` + `ItemList`; channel isolation through the API mock `[OQ-1]`;
  robots "index, follow" for a page with 2, 3 and 8 filter values, and the `x-robots-filtered-listings`
  header never read on this route (FR-019).
- [X] T041a [P] [US1] [US2] Failing `SF/test/filter-landing-pages/landing-route.test.tsx` `[OQ-5]` (FR-018): for each of
  `sort`, `limit`, `view`, `cursor`, `utm_source`, `gclid` and an unknown parameter, alone and combined,
  the landing page's canonical is `paths.canonical` with **no** query part; the same holds after
  following the category route's 308 with those parameters carried.
- [X] T042 [P] [US2] Failing `SF/test/filter-landing-pages/category-route.test.tsx`: matching state ⇒
  `308` to the landing path with non-filter parameters in order `[OQ-5]`; order/duplicate-insensitive;
  no redirect with a price bound, an extra value, another attribute, or no version in L; redirect not
  storable beyond one hour; the category route's robots and canonical are whatever PR-9's rule gives
  (this module adds nothing to them); chip and clear links resolve through `landingHref`; "popular
  selections" rendered in position order, at most 24 links with 30 pages on the category (FR-016),
  absent when empty.
- [X] T043 Extract `SF/components/CategoryListing.tsx` from `SF/app/(catalog)/c/[slug]/page.tsx` with no
  behaviour change (existing storefront tests green before any new code).
- [X] T044 Implement `SF/lib/api/filter-landing-pages.ts`; T040 green.
- [X] T045 Implement `SF/app/(catalog)/c/[slug]/[landing]/page.tsx` and `seo.ts`; T041 green.
- [X] T046 Implement the category route changes, `FilterPanel` (`landingHref`, `formAction`),
  `SF/components/LandingPageLinks.tsx`, `commerce.listing.popularSelections` in
  `SF/lib/i18n/messages/commerce.ts` (EN + PL); T042 green.
- [X] T047 [P] Add `'/c/[slug]/[landing]'` to `SITEMAP_DYNAMIC_ROUTES` — the storefront's route table,
  which `check:storefront-indexability` reconciles with the route files — in `SF/lib/seo/sitemap-routes.ts`
  if spec 217's T051 has moved it there, else in `SF/app/sitemap.ts`; keep the check and
  `BT/unit/scripts/check-storefront-indexability.test.ts` green. Required by the new route, not by the
  sitemap source (research R-17); landing pages are in no sitemap until PR-5.
- [X] T048 [P] [US8] SC-004 equivalence test `SF/test/filter-landing-pages/off-state.test.tsx`: 100 addresses
  (landing, matching query states, plain states) — module off ⇒ identical status, `Location`, robots
  and canonical to a tree without the module under the same `seo` policy `[OQ-9]`; module on with no
  landing page ⇒ identical too, for both values of the `seo` setting `[OQ-10]`.
- [X] T049 SC-003 bench `BT/perf/filter_landing_pages/category-render.bench.ts` (500 pages on one
  category, p95 with vs without ≤ 20 ms); must pass before PR-4 merges.
- [X] T050 PR-4 verification incl. `pnpm --filter storefront run test` and `pnpm --filter storefront run build`.

## Phase 6: Documentation, core (PR-8)

- [x] T051 [P] `FLP/docs/filter-landing-pages.md` (English): what a landing page is, address rules
  `[OQ-1]`, filters and the no-price rule `[OQ-4]`, redirect of the query form and the bare canonical
  `[OQ-5]`, landing pages are always indexable and other filtered states follow the SEO module's setting
  (named, not linked) `[OQ-2]`, pagination and follow-up #2698 `[OQ-3]`, content `[OQ-6]`, sitemap
  (after spec 217), automatic redirects (with URL redirects), the file `[OQ-8]` and the Magento
  mapping, off-state and retiring landing pages through URL redirects `[OQ-9]` — including that a browser which
  cached a 308 from the category route keeps following it after a landing page is switched off **and
  after the module itself is switched off**, and that a temporary URL redirects rule is the remedy, the custom-storefront
  contract; no link to a sibling module page or the site tree
  (`specs/conventions/module-documentation.md`). *Done for what is built. The pull request that ships a
  part writes its section, English and Polish: PR-5 the sitemap, PR-6 automatic redirects, PR-7 the file
  and the Magento mapping, PR-9 the other filtered states. The cached-308 remedy is left out: the storefront
  sends the redirect with `no-store` (`contracts/storefront-api.md` §5), so no browser keeps it.*
- [x] T052 [P] Polish page under `docs/i18n/pl/…` (cache entry + materialised file);
  `check:docs-translations`.
- [x] T053 Upgrade note in the open release's `docs/docs/upgrading-an-instance/<version>.md` + Polish:
  **Operators** (new module, on by default, no storefront change until a landing page is defined
  `[OQ-10]`); **Storefronts** (the two endpoints, the landing route, the category redirect, the bare
  canonical, cache tags; an unchanged custom storefront serves no landing pages and keeps today's
  behaviour); **Module authors** (`reachableStorefrontPaths`, the event, the zone). The filtered-listing
  robots section is PR-9's (T111), in the same file. *Done with PR-3b.*
- [x] T054 `check:module-docs`, `build:docs`; changesets completed; PR-8 verification.

## Phase 7: Sitemap source (PR-5) — US4

Against `specs/217-sitemap-index/contracts/sitemap-sources.md` §1 (`SitemapSource`,
`createSitemapChangeRelay()`) and research R-8. No file of `seo`, of `CON/seo-sitemap.ts` or of the
storefront's sitemap is edited; 217's structural test T007a must stay green.

- [x] T060 [P] [US4] Failing `FLP/src/backend/services/sitemap-source.test.ts` `[OQ-7]`: `type` `'landing'`,
  `contributorModuleId` `'filter_landing_pages'`; `list` keyset over active, valid pages of the channel
  (`after < key < before`, at most `limit`, `next` set while more remain, key = id text, strictly
  increasing); entries only for servable languages in `channel.languages` whose category
  `reachableStorefrontPaths` answers; `path` prefixed and `logicalPath`
  unprefixed; alternates and `xDefaultPath` equal to the resolve endpoint's `paths` for the same page;
  `lastModified = contentChangedAt`, never "now"; no `images`; every `path`, `logicalPath` and
  `xDefaultPath` is bare — no `?`, no `#` (217 FR-018); a page with no listable entry is not an
  entity; a version the emptiness record marks empty is not an entry and no other entry names it as an
  alternate (FR-023, research R-20); `list` applies no redirect filter, channel gate or de-duplication (a stub port that would
  redirect an address is never called).
- [x] T060a [P] [US4] Failing `FLP/src/backend/sitemap-relay.test.ts`: with a registry stub that records
  `connect`, `filter_landing_pages.changed.v1` ⇒ `notify({ salesChannelIds, entityIds: landingPageIds })`
  (both causes, `write` and `category`); `sales_channels.membership_changed` with `entityType: 'category'`
  ⇒ `notify({ salesChannelIds: [channelId], entityIds: null })`, and `category.deleted.v1` ⇒ the same for
  every channel (issue #2680), nothing for another `entityType`; a `notify` before `connect` is
  a no-op and throws nothing; the subscribers are registered through `ctx.subscribe` in
  `FLP/src/backend/index.ts` (presence-gated); the boot hook registers the source **unconditionally**
  — no presence probe, no condition — with exactly one source of type `landing` (217 at `0da348f93c`:
  an effectively present contributor without a registered source fails the channel's build); a
  malformed or duplicate source is refused by the stub, as 217's registry does; nothing in the module
  reads its own presence for the sitemap (off/absent are `seo`'s classification).
- [x] T061 Implement `FLP/src/backend/services/sitemap-source.ts` around `createSitemapChangeRelay()`, the
  contribution-only boot hook pushing it into `seoSitemapSourceRegistry`, the two subscribers calling
  `notify`, and the `contributes-to` edge in `FLP/src/manifest.ts`; T060, T060a green;
  `check:subscribe-seam`, `check:port-dependencies`, `check:entry-presence`.
- [x] T063 [P] [US4] [US8] Failing then green `BT/integration/filter_landing_pages/sitemap.test.ts`: the
  channel index names `sitemap-landing-1.xml`, between the `cms` and `products` files (alphabetical by
  type code); a landing page with products in English and none in Polish lists the English address
  only, with no Polish alternate (FR-023); a public "always" redirect rule over one landing address removes it while a lazy rule's
  live source stays (217's central pipeline, applied with no code here); editing one landing page
  re-renders only its part and moves only its entries' `lastmod`; a category key change moves the
  landing entries' paths after the dirty render; a committed import (PR-7, when merged) marks only the
  pages it touched; module **off** ⇒ no landing file served from the next request, others unchanged,
  and a new generation built meanwhile copies the landing rows forward with `contributor_module_id`
  `filter_landing_pages` and their `content_changed_at` unchanged; back **on** ⇒ only `landing` is
  marked and the files are served again; module **absent** from the composition ⇒ the landing rows are
  dropped by the next generation; no active page ⇒ no file.
  *As built:* the parts `seo` does alike for every contributor (one part rendered again, an off
  module's rows carried forward, an absent one's dropped, redirects, an import's marks) stay with 217's
  `sitemap-freshness`, `sitemap-contributor-off` and `sitemap-redirects` tests. This test holds the
  channel's category rule instead, on the sitemap and on the address itself, and takes over 221 T042's
  assertion that no listed address carries `page`.
- [x] T064 Docs fragment (EN + PL) in `FLP/docs/filter-landing-pages.md` (sitemap section: what is listed,
  freshness, the unlabelled type on the SEO admin card until `seo` adds a label — 217 FR-082),
  changeset (`mod-filter-landing-pages`: minor); PR-5 verification incl. 217's
  `BT/unit/seo/sitemap-no-type-list.test.ts`.

## Phase 8: Automatic redirects (PR-6) — US6, US5

- [x] T070 [P] [US6] Failing `FLP/src/backend/services/address-source.test.ts` `[OQ-7]`: every member of
  research R-9's table (`compileAddresses` public + paths, `classifyPaths` live **only** for a servable
  version's current address — an inactive page, a needs-attention page, a page whose category is
  inactive or unreachable, and a language with no version each ⇒ not `live` (FR-032, review S3), `resolveKeys` by
  `<channel>/<code>` and id, `missing`, empty `formerAddresses`, `addressesOf`, `listAddresses` paging),
  and `changedIds(event, payload)` of the `UrlAddressSource` contract (`CON/url-redirects.ts`; it
  replaced the `entityIdsFrom` that #2682 had proposed): our event ⇒ its `landingPageIds` for both
  causes; another event name ⇒ `[]` (no landing address moves on it); our event with a payload that
  does not parse ⇒ `'*'` (every landing page, the contract's "cannot say").
- [x] T071 Implement `address-source.ts` (including `changedIds` per the contract), its contribution-only
  boot hook and the `contributes-to` edge; T070 green.
- [x] T072 [P] [US5] Failing tests: `validate` returns `LANDING_ADDRESS_SHADOWS_REDIRECT` from
  `urlRedirectRuleReadPort.rulesAtSources`; create/update without the accepted rule ids ⇒ `428`; with
  them ⇒ saved; URL redirects absent ⇒ no warning and no `428`. (Unit: `landing-redirect-shadows.test.ts`,
  `landing-page-admin.service.test.ts`; contract: `BT/contract/filter_landing_pages/redirect-confirmation.test.ts`;
  admin: the editor's confirmation in `FilterLandingPageEditor.test.tsx`. The import's dry-run
  `shadows_redirect` row warning — one `rulesAtSources` call per channel for the file, after the plan
  settles the URL keys, accepted rows only, never on apply — is in `landing-page-import-plan.test.ts`,
  `landing-redirect-shadows.test.ts` and `BT/contract/filter_landing_pages/import-redirect-shadows.test.ts`.)
- [x] T073 Implement the warning (`lazyPort` after `effectiveState.isPresent('url_redirects')`) and the
  `degrades-without` edge; `check:port-dependencies`, `check:port-catches`; T072 green. The `428` is
  `FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED` with `details.shadows[]` `{ languageCode, path,
  ruleId, applies }`; the editor confirms and resends with the rule ids, as catalog does for a category key.
- [x] T074 [US6] `BT/integration/filter_landing_pages/redirects.test.ts` with `url_redirects` on, the
  reconcile confined to the file's own rows (`confineReconcile`): slug change ⇒ one permanent redirect
  to the new address; category key change ⇒ every landing page's former address redirects in one hop;
  `a → b → c`; URL redirects off during a change ⇒ no rule later; the change event puts the page in the
  fast path through `changedIds` and its drain records the rule within seconds, and with the event
  dropped in the fixture the 15-minute reconcile still creates it (SC-005); deactivating a landing page
  whose former address has a rule ⇒ `classifyPaths` no longer answers `live` for its current address,
  so an operator's "only when not found" rule there comes into force rather than being compiled away
  as shadowed by a live page, and the former address's automatic rule is kept (`target_unavailable`
  while the page is not served) and redirects to the page in one hop again once it is re-activated
  (FR-032).
- [x] T075 Docs fragment in English **and** Polish (`docs/i18n/pl/` cache entry + materialised file,
  `check:docs-translations`; review S4), changeset; PR-6 verification. Done in PR #3003 (`90365a9a9d`: module page *Automatic redirects* section and corrected passages, the 0.117.0 note, EN and PL).

- [x] T075a [US6] **With the merge of `master` that brings issue #2680** (coordinator ruling, 2026-12-23; until then the 15-minute reconcile covers it): add `sales_channels.membership_changed` to the address source's `changeEvents`, with `changedIds` answering `'*'` when the payload's entity type is `category` (a channel's category assignments can change every landing page's address there) and `[]` otherwise. It waits for #2680's `url_redirects` change (spec 213 T041c, #2983), after which an event a source names compiles only the channel it names; on this branch it compiles every channel and reds `url_redirects/compile.test.ts` (reverted in PR-6, `a6860dfa0b`). Failing test first in `address-source.test.ts` and `redirects.test.ts`: a category's assignment change on one channel moves its landing pages' addresses there and creates no automatic rule. (The restricted-channel case of `BT/integration/filter_landing_pages/channel-categories.test.ts` is on since PR-5, whose read follows the channel rule.)

## Phase 9: Import and export (PR-7) — US7

- [x] T080 [P] [US7] Failing `FLP/src/backend/services/landing-page-import.test.ts`: `exportRows` (one row
  per page × language, keyset) `[OQ-8]`; `importRows` dry run reports every reason and warning of
  `contracts/csv-format.md` §3; grouping and shared-column agreement; no delete by omission; one
  `filter_landing_page.import` Command per applied call; unchanged file ⇒ all `unchanged`.
- [x] T081 Implement the read and command ports (`ctx.di.providePort`, presence-gated); T080 green. If
  PR-6 has merged, emit `shadows_redirect` warnings through `rulesAtSources`. PR-6 had not merged: the warning is PR-6's.
- [x] T082 [P] [US7] Failing `IE/src/backend/services/adapters/filter-landing-pages.adapter.test.ts`: header, gate per
  direction, `readCsvCell` round trip of `=`, `+`, `-`, `@` cells, 50 000-row cap, entity withdrawn while
  `filter_landing_pages` is off.
- [x] T083 Implement the adapter and the `degrades-without` edges in `IE/src/manifest.ts`; T082 green.
- [x] T084 SC-006 bench `BT/perf/filter_landing_pages/import-dry-run.bench.ts` (10 000 rows < 60 s,
  zero missed planted defects).
- [x] T085 Docs fragment (file format, Magento mapping) in English **and** Polish (`docs/i18n/pl/`,
  `check:docs-translations`; review S4), changesets (`mod-import-export`: minor); PR-7
  verification.

## Phase 10: Close

- [x] T090 Open the integration merge request into `master` after PR-8 and PR-9; run `backend-suite.yml`
  on the integration branch first and attach the run.
  *(`backend-suite.yml` on the integration branch's final tree, `fa9462c8d7`: 7 of 7 jobs green, run
  [51577998957](https://github.com/endora-commerce/endora-commerce/actions/runs/51577998957).)*
- [x] T091 Update this file's FR → test map with the final test paths.

## Phase 11: Listing robots policy (PR-9) — US3 `[OQ-2]` `[R-A]` `[R-B]` `[R-C]`

The filter threshold is `seo`'s (rulings OQ-2 (b), A, B); the `/catalog?q=…` `noindex` is the catalogue
route's own declaration (ruling C); research R-5; `contracts/seo-listing-robots.md`. **No
search-results setting, header or policy member, and no edit to `SF/app/(catalog)/search/page.tsx`**:
the search page's robots are spec 217's (ruling OQ-13, T050a, T051). No task here touches `FLP/` or
depends on a landing-page task; it can start right after T000.

- [x] T100 [P] [US3] Failing additions to `SEO/src/backend/services/robots-policy.test.ts`:
  `filteredListingPolicyForToken` (`two_or_more_filters` ⇒ 2, `never` ⇒ `null`, anything else ⇒
  `UnknownFilteredListingsTokenError`); the manifest's `enumOptions` for `seo.noindex_filtered_listings`
  equal the map's tokens; default `two_or_more_filters`; the manifest declares no search-results
  setting `[R-C]`.
- [x] T101 Add the setting to `SEO/src/manifest.ts` and the interpretation to
  `SEO/src/backend/services/robots-policy.ts`; label, description and choice labels in
  `SEO/i18n/{en,pl}.json` (`specs/conventions/module-i18n.md`); T100 green.
- [x] T102 [P] [US3] Failing additions to `CON/seo.test.ts` over new `CON/seo-listing-robots.vectors.ts`:
  `storefrontRobotsPolicySchema` accepts the answer with and without `listings` and drops an unknown
  member; `listingFilterCount` (values de-duplicated per key, + 1 for any price bound, `sort` / `limit`
  / `view` / `cursor` never counted); `listingHasQuery` (absent, empty, blank ⇒ false; a phrase, a
  repeated `q` ⇒ true); `listingIsNoindex` for both surfaces × count × query × policy (`2`, `null`,
  absent): `category` and `catalog` share the threshold `[R-B]`; `catalog` with a query is `true` for
  every policy including absent `[R-C]`; `category` ignores `q`.
- [x] T103 Implement the schema member and the pure helpers in `CON/seo.ts`; T102 green.
- [x] T104 [P] [US3] Failing additions to `BT/contract/seo/robots-policy.contract.test.ts` and
  `BT/integration/seo/robots-policy-channel-scope.test.ts`: `listings.noindexFromFilterCount` per
  channel value, else the all-channels value, else the default; an unreadable stored value ⇒ `null`, a
  log entry, `200` with `index`/`follow` intact; no other member under `listings`; `filter_landing_pages`
  on, off or absent ⇒ an identical answer (FR-072); and in `BT/integration/seo/off-state.test.ts`:
  `seo` off ⇒ `503 MODULE_DISABLED`.
- [x] T105 Implement in `SEO/src/backend/routes.ts`; regenerate `BT/fixtures/openapi-baseline.json` the way
  its test says; T104 green.
- [x] T106 [P] [US3] Failing storefront tests: `SF/test/seo/crawler-policy.test.ts` (member carried
  through the cached read; absent ⇒ absent); `SF/test/seo/robots-directive.test.ts` and
  `SF/test/seo/middleware-robots.test.ts` (`x-robots-filtered-listings` written or **deleted** on every
  request — a client-supplied value never reaches the render; only a positive integer is accepted; no
  other listing header exists `[R-C]`); new `SF/test/seo/listing-metadata.test.ts` and
  `SF/test/app/listing-robots.test.ts`, the SC-008 matrix over the two pages' real `generateMetadata`:
  `/c/<key>` and `/catalog` with 0 – 3 values, a price bound, a cursor, under policy `2` / `null` /
  absent ⇒ either `robots: { index: false, follow: true }` with **no canonical and no alternates**
  (rulings OQ-2 (a), A), or today's metadata byte for byte — never both; the two pages answer alike for
  the same state (one code path) `[R-B]`; `/catalog` with a non-blank `q` (with and without filters,
  sort, cursor) ⇒ `noindex, follow`, no canonical, no alternates under every policy, with the header
  absent and with `seo` off `[R-C]` (FR-075); `/catalog` with an empty or blank `q` ⇒ an ordinary
  state; `seo` off ⇒ today's metadata for every state without a query; the landing route never reads
  the header.
- [x] T107 Implement `SF/lib/seo/crawler-policy.ts`, `SF/lib/seo/robots-directive.ts`, `SF/middleware.ts`,
  new `SF/lib/seo/listing-metadata.ts`, and the `generateMetadata` of `SF/app/(catalog)/c/[slug]/page.tsx`
  and `SF/app/(catalog)/catalog/page.tsx` (which starts taking `searchParams`; its doc block, which
  today says every state canonicalises to `/catalog`, states the threshold and the query rule); T106
  green; `SF/test/conformance/robots-directive.spec.ts`, `SF/test/seo/page-alternates.test.ts` and
  `SF/test/seo/route-declarations.test.ts` stay green; `check:storefront-indexability` unchanged
  (`/catalog` remains an indexable route; 217's T050a on the search page stays green — this PR does
  not touch that page).
- [x] T108 [P] [US3] [US8] Failing addition to `seo`'s manifest test (`SEO/src/backend/manifest.test.ts`,
  or `SEO/src/manifest.test.ts` if spec 217's T057a has created it): the description and
  `module.description` in `SEO/i18n/{en,pl}.json` say that switching `seo` off also withdraws the
  "do not index filtered listings" directive (FR-073), beside the existing sentences, and say nothing
  about search.
- [x] T109 Rewrite the description in `SEO/src/manifest.ts` and `module.description` in
  `SEO/i18n/{en,pl}.json` — keeping spec 217's T057b clause when it has landed (research R-17);
  `manifests:generate`; T108 green.
- [x] T110 [P] Docs: `SEO/docs/seo.md` (English) and its Polish page — the threshold on category and
  catalogue listings, the setting, no canonical and no hreflang on a `noindex` state and why, the
  off-state, the catalogue with a query following the search page's rule with no setting (and that
  the search page's own rule is described where 217 documents it), the custom-storefront contract
  (`contracts/seo-listing-robots.md` §3 – §4); `check:docs-translations`.
- [x] T111 Upgrade note section in the open release's `docs/docs/upgrading-an-instance/<version>.md` +
  Polish, marked **breaking**: (1) for every instance with `seo` on, category and catalogue listings
  with two or more active filter values start sending `noindex, follow` and drop their canonical and
  hreflang — keep today's behaviour with "Do not index filtered listings" at *Never* (all channels or
  per channel); (2) for every instance, `/catalog?q=…` pages send `noindex, follow` without canonical
  or hreflang, with no setting, because they are the search results the search page shows; (3) the
  search page itself leaving the index is spec 217's change — cite its upgrade-note section (217
  ruling OQ-13), do not repeat it; what a custom storefront adds (the header and `listingIsNoindex`'s
  rule) and that an unchanged one keeps today's behaviour. Changeset `.changeset/2668-seo-listing-robots.md`
  (`@endora-commerce/mod-seo`, `@endora-commerce/contracts`: minor; the body names (1) and (2) and
  points to 217 for `/search`) per `specs/conventions/release-intent.md`.
- [x] T112 PR-9 verification: typecheck, lint, `pnpm --filter storefront run test` and `build`, the `seo`
  and contracts package tests, `check:language`, `check:naming`, `check:storefront-indexability`, the
  targeted backend contract and integration files of T104 with `TEST_DATABASE_URL`.

## Dependencies & execution order

- PR-1 → PR-2 → PR-4 (and spec 214 merged before PR-4); PR-3 after PR-1 (paths in the editor need PR-2);
  PR-8 after PR-4; PR-9 any time after T000, independent of PR-1 – PR-8; then the integration MR.
- PR-5 after the core and spec 217's registry (its PR-1 + PR-2); PR-6 after the core and spec 213 PR-2 +
  PR-7 + the #2682 amendment; PR-7 after the core. PR-5, PR-6, PR-7 are independent of each other.
- Inside a phase, `[P]` test tasks can be written in parallel; each implementation task waits for its
  test task.

## Parallel examples

- PR-1: T003, T005, T007, T011, T013, T015, T017 (tests in different files) together; then T004, T006,
  T008 in parallel; T012 → T014 → T016.
- PR-4: T040, T041, T041a, T042, T047 together, after T043.
- PR-9: T100, T102, T104, T106, T108 together; then T101, T103 in parallel; T105 and T107 after T103.

## Implementation strategy

MVP = PR-1 + PR-2 + PR-3 + PR-4 (+ PR-8 docs) + PR-9: operators create landing pages and the storefront
serves, links, redirects and indexes them correctly, and the rest of the facet space stays out of the
index (US1, US2, US3, US5, US8). Sitemap (US4), automatic redirects
(US6) and the file (US7) follow as their external dependencies land.

## FR → test map

| FR | Tests |
| --- | --- |
| FR-001 – FR-005 | `FLP/src/backend/services/landing-page-writer.test.ts`, `FLP/src/backend/commands/filter-landing-page.commands.test.ts`, `BT/contract/filter_landing_pages/admin-api.test.ts`, `CON/filter-landing-pages.test.ts` |
| FR-010 – FR-013 | `FLP/src/backend/services/landing-page-index.test.ts`, `BT/contract/filter_landing_pages/storefront-api.test.ts`, `SF/test/filter-landing-pages/landing-route.test.tsx`, `SF/test/filter-landing-pages/landing-pages-numbered.test.tsx` |
| FR-014 – FR-016 | `SF/test/filter-landing-pages/category-route.test.tsx`, `BT/contract/filter_landing_pages/storefront-api.test.ts` |
| FR-017 | `SF/test/filter-landing-pages/category-route.test.tsx`, `SF/test/seo/listing-robots.test.ts` |
| FR-018, FR-019 | `SF/test/filter-landing-pages/landing-route.test.tsx` |
| FR-020, FR-021 | `FLP/src/backend/services/sitemap-source.test.ts`, `BT/integration/filter_landing_pages/sitemap.test.ts` |
| FR-022 | `FLP/src/backend/subscribers.test.ts`, `BT/integration/filter_landing_pages/subscribers.test.ts`, `BT/integration/filter_landing_pages/channel-categories.test.ts`, `BT/integration/filter_landing_pages/sitemap.test.ts` |
| FR-023 | `FLP/src/backend/services/landing-page-index.test.ts`, `SF/test/filter-landing-pages/landing-route.test.tsx`, `BT/integration/filter_landing_pages/sitemap.test.ts` |
| FR-030, FR-032 | `FLP/src/backend/services/address-source.test.ts`, `BT/integration/filter_landing_pages/redirects.test.ts` |
| FR-031 | `FLP/src/backend/services/landing-redirect-shadows.test.ts`, `FLP/src/backend/services/landing-page-admin.service.test.ts`, `BT/contract/filter_landing_pages/redirect-confirmation.test.ts`, `BT/contract/filter_landing_pages/import-redirect-shadows.test.ts` |
| FR-040 | `FLP/src/backend/manifest.test.ts`, `BT/contract/filter_landing_pages/admin-api.test.ts`, `BT/contract/filter_landing_pages/palette-actions.test.ts`, `admin/test/modules/filter_landing_pages/FilterLandingPagesList.test.tsx` |
| FR-041 | `admin/test/modules/filter_landing_pages/FilterLandingPageEditor.test.tsx`, `admin/test/modules/filter_landing_pages/FilterLandingPagesList.test.tsx` |
| FR-042 | `FLP/src/backend/commands/filter-landing-page.commands.test.ts`, `BT/contract/filter_landing_pages/admin-api.test.ts`, `BT/contract/import_export/filter-landing-pages.test.ts` |
| FR-043 | `FLP/src/backend/services/landing-page-import-plan.test.ts`, `IE/src/backend/services/adapters/filter-landing-pages.adapter.test.ts`, `BT/contract/import_export/filter-landing-pages.test.ts`, `admin/test/modules/import_export/filter-landing-pages-import.test.tsx` |
| FR-044 | retired (ruling OQ-2 (b)) — see FR-073 |
| FR-050 | `BT/contract/filter_landing_pages/off-state.test.ts`, `admin/test/modules/filter_landing_pages/off-state.test.tsx`, `SF/test/filter-landing-pages/off-state.test.tsx`, `BT/integration/filter_landing_pages/sitemap.test.ts` |
| FR-051 | `FLP/src/backend/routes.storefront.test.ts`, `BT/contract/filter_landing_pages/storefront-api.test.ts` |
| FR-052, FR-053 | `FLP/src/backend/manifest.test.ts`, `SF/test/filter-landing-pages/off-state.test.tsx` |
| FR-060 | no test of its own: `check:module-docs` and `check:docs-translations` |
| FR-070, FR-071, FR-074, FR-075 | `CON/seo.test.ts`, `SF/test/seo/listing-robots.test.ts`, `SF/test/seo/listing-metadata.test.ts` |
| FR-072 | `BT/contract/seo/robots-policy.contract.test.ts`, `BT/integration/seo/robots-policy-channel-scope.test.ts` |
| FR-073 | `SEO/src/backend/services/robots-policy.test.ts`, `BT/integration/seo/robots-policy-channel-scope.test.ts` |
| SC-003 | `BT/perf/filter_landing_pages/category-render.bench.ts` |
| SC-004 | `SF/test/filter-landing-pages/off-state.test.tsx` |
| SC-005 | `BT/integration/filter_landing_pages/redirects.test.ts` |
| SC-006 | `BT/perf/filter_landing_pages/import-dry-run.bench.ts` |
| SC-008 | `SF/test/seo/listing-robots.test.ts` |

SC-001 and SC-002 are covered by the tests of FR-010 – FR-016. SC-007 (an operator needs under three
minutes) has no automated test.

## Owner-ruling index (ruled 2026-12-17; tags kept for traceability)

| Ruling | Tasks |
| --- | --- |
| OQ-1 address shape: nested `/c/<key>/<slug>` | T010, T011, T021, T041, T051 |
| OQ-2 `noindex, follow` at 2+ filters, `seo`-owned, no canonical beside it | T100 – T112 (PR-9); T003 and T009 no longer carry it; T042, T048, T051 name it |
| A no hreflang beside a listing `noindex` | T102, T106, T107, T110 |
| B `/catalog` threshold, same code | T102, T106, T107 |
| C search `noindex` structural: no setting (`/search` is 217 OQ-13); `/catalog?q=…` route-declared | T100, T102, T106, T107, T110, T111 |
| OQ-3 pagination canonical kept; #2698 follow-up | T041, T051 |
| OQ-4 attributes only, no price | T003, T011, T051 |
| OQ-5 308 with carried parameters; bare canonical | T041a, T042, T051 |
| OQ-6 content model | T033, T051 |
| OQ-7 new module; 217 sitemap registry (unconditional registration, `seo`-side off/absent classification); 213 address registry | T001, T009, T060, T060a, T063, T070 |
| OQ-8 file format | T080, T051 |
| OQ-9 404 while off; description warns | T009a, T009, T048, T051 |
| OQ-10 on by default; no effect until a landing page exists | T009a, T009, T048, T053 |
