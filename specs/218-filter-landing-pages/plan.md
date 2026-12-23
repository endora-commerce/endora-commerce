# Implementation Plan: Filter landing pages — indexable filter combinations per sales channel and language

**Branch**: `feat/218-filter-landing-pages` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/218-filter-landing-pages/spec.md`; GitHub issue #2668.
**Measured against**: `origin/master` `84b4071b9e`; `specs/214-category-url-keys/` on
`origin/feat/214-category-url-keys` (PR #2679); `specs/217-sitemap-index/` on
`origin/feat/217-sitemap-index` `0da348f93c` (PR #2696, after its architecture review — its head may move;
see *Cross-spec findings*); `specs/213-url-redirects/` on `origin/feat/213-url-redirects` `c128a4ab28`
plus the agreed #2682 amendment. Every file cited was read at those commits.
**Owner rulings**: OQ-1 – OQ-10 recorded 2026-12-17 (spec.md § *Owner rulings*); tasks that implement
one keep their `[OQ-n]` tag for traceability; none is blocked.

## Summary

Operators define **filter landing pages**: on one sales channel, a category plus 1–8 attribute
values, with one version per channel language carrying a slug, title, meta description, heading and
two Page Builder documents (introduction, footer). A version is served by the reference storefront at
`/<prefix>/c/<category effective key>/<slug>` with a bare self canonical, hreflang alternates and
"index, follow"; the query form of the same state redirects permanently (308) to it, carrying the
non-filter parameters; chip and clear links and a "popular selections" block link it. Pagination keeps
canonicalising to the first page (cursor pagination; numbered pages are #2698). Landing pages are a
contributed `landing` source of spec 217's declared sitemap registry, reporting their own changes
through its change relay, and a tracked entity type of spec 213's address registry (with
`changedIds`, #2682), so slug and category-key changes leave one-hop redirects. A new module
`filter_landing_pages` owns it all; `catalog` gains one additive read-port method, `cms` one zone
contribution, `import_export` one adapter.

Separately, and owned by **`seo`** (rulings OQ-2 (b), A, B): category (`/c/<key>`) and catalogue
(`/catalog`) listing states with two or more active filter values carry `noindex, follow` with **no
canonical and no hreflang alternates**, behind one per-channel SEO setting, "Do not index filtered
listings" (default "two or more"). It applies whether landing pages are on or not and is withdrawn only
with `seo` off. Search `noindex` is **structural** (ruling C): the search page is spec 217's (ruling
OQ-13, T050a), and `/catalog?q=…` — verified to render the same results — declares the same
`noindex, follow` without canonical or alternates from its own route, with no setting. One storefront
function applies both. All of it ships as `seo`'s own PR (PR-9) on the integration branch with a
breaking-change upgrade note. No new dependency.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2 (backend), Next.js 15 / React 19 (storefront), React 19 + Vite (admin)
**Primary Dependencies**: the existing stack only (Fastify, MikroORM, Zod, ioredis); no new runtime, dev or workspace dependency
**Storage**: PostgreSQL — two module tables (`filter_landing_pages`, `filter_landing_page_languages`); Redis pub/sub channel `b2b:filter_landing_pages:changed`; one new `seo` setting row type (Settings module)
**Testing**: Vitest (contracts, backend unit/contract/integration, module co-located tests, storefront, admin)
**Target Platform**: Linux server (API), Next.js storefront, admin SPA
**Project Type**: web application (monorepo: module package + contracts + storefront + admin)
**Performance Goals**: category render with landing pages adds ≤ 20 ms p95 (SC-003); 10 000-row dry run < 60 s (SC-006)
**Constraints**: off ⇒ storefront answers identical to "never installed" (SC-004); on with no landing page ⇒ identical too (OQ-10); one-hop redirects everywhere (FR-013, FR-014); never a `noindex` beside a canonical (SC-008); channel-scoped, fail-closed reads (XII)
**Scale/Scope**: ≤ 20 000 landing pages per channel; tens per category; ≤ 8 filter values per page

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1 design and again after the owner rulings of 2026-12-17 — passes.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | All landing state in `filter_landing_pages` (research R-1); the listing robots rule in `seo`, which owns crawler policy (R-5), with no edge between the two. Cross-module only through ports (`catalogCategoryReadPort` incl. one additive method, `catalogAttributeReadPort`, `catalogProductFilterPort`, `urlRedirectRuleReadPort`), two contribution registries (217's `seoSitemapSourceRegistry`, 213's `urlAddressSourceRegistry`), an admin zone filled by `cms`, and two published ports consumed by `import_export`. No table of another module is read. |
| II API-first | Pass | `packages/contracts/src/filter-landing-pages.ts` (schemas, signature helpers + vectors, event, ports), `storefront-cache-tags.ts`, `admin-contributions.ts` (zone), `catalog.ts` (port method), `seo.ts` (optional robots-policy member + pure helpers + vectors) written first; additive only, with changesets. No edit to 217's `seo-sitemap.ts`. |
| III TDD (NN) | Pass | Every phase opens with failing tests; FR → test map in tasks.md; shared signature vectors run by contracts, backend and storefront. |
| IV YAGNI / deps | Pass | No dependency. No price ranges, no numbered pagination, no import undo, no record tab, no `seo` override type, no middleware map (research R-3 – R-7, R-13). |
| V / VI / VIII | Pass | Module id `filter_landing_pages` (plural snake_case), tables plural snake_case, permission codes `filter_landing_pages:*`, Command actions `filter_landing_page.*`, URL paths kebab-case (`/filter-landing-pages`), English artefacts; `check:naming`, `check:language`. |
| VII SEO / performance | Pass | Server-rendered landing pages with bare canonical, hreflang, JSON-LD, OG; one-hop redirects; `noindex, follow` without canonical or hreflang on facet states (OQ-2, A, B, `seo`) and on `/catalog?q=…` (C); sitemap entries with alternates; SC-003 bench gates PR-4. |
| IX UI reuse | Pass | Admin-kit data table, saved views, kit fields, the existing category tree picker, `ContentLanguageTabs`, the CMS Page Builder canvas through a zone; storefront reuses `FilterPanel`, `CategoryContent`, `Pagination`, `ProductGrid` (listing body extracted, not duplicated). Designer review before PR-3 merges. |
| X Queues | Pass | No long-running work of its own: imports run inside the import/export centre's existing job; sitemap rendering is 217's worker; reconcile is 213's. Subscribers are `ctx.subscribe`. |
| XI Tenancy (NN) | Pass | `@GlobalEntity()` tables (channel configuration); the storefront listing uses the existing audience-aware call; subscribers under `enterSystemScope`; no tenant-scoped data touched, no "no-organization" path. |
| XII Channel scoping (NN) | Pass | Every storefront read resolves the channel and filters by it, unresolved ⇒ 404; membership through the sanctioned accessor and catalog's port; cross-channel tests (T021, T041). |
| XIII Command Bus (NN) | Pass | create / update / delete / import are Commands with values (global entity); Page Builder documents recorded as size + hash (research R-12). Index rebuilds, revalidation and sitemap `notify` are derived state, not writes. The `seo` setting is written through the Settings module's existing audited path. |
| XIV Entity-agnostic | Pass | Attribute-driven filters; entity-agnostic registries; no bespoke columns elsewhere. |
| XV Untouched core | Pass | No deployment names; an overlay can add landing pages through the API or the file. |
| XVI Palette | Pass | Two actions (list, new). |
| XVII Toggleable (NN) | Pass | `filter_landing_pages`: deactivatable, default on (OQ-10) and inert until a landing page exists. Off ⇒ routes 503; storefront presence check ⇒ landing 404, category identical to never-installed (SC-004); sitemap type withheld by 217's registry; 213 targets unknown, not purged; import entity withdrawn; subscribers and work hooks gated; admin absent; the activation control's description warns of the 404s (OQ-9, FR-052); nothing deleted (research R-14). `seo` off ⇒ the filter-threshold rule is withdrawn (the route-declared `/catalog?q=…` rule is not `seo`'s and stays) through the existing `MODULE_DISABLED` path and its description says so (R-5, FR-073). |

*Performance & Scale Targets*: unaffected adversely; SC-003 measured before PR-4 merges.

## Decisions (summary of research.md)

| # | Question | Decision |
| --- | --- | --- |
| R-1 | Owner (ruling OQ-7) | New module `filter_landing_pages`; binding only on non-deactivatable `assets_library`, `auth`, `catalog`, `settings`; owns no robots policy |
| R-2 | Address (OQ-1) | `/c/<effective category key>/<slug>`, slug unique per channel × category × language; storefront route `c/[slug]/[landing]`; 214's `categoryForKey` then this module's resolve; one hop by construction |
| R-3 | Filters (OQ-4) | 1–8 option/boolean values over ≤ 4 filterable attributes; brand is an attribute; no price range; canonical signature shared by contracts, backend, storefront, file |
| R-4 | Query form (ruling OQ-5) | Permanent redirect (308) to the clean address, non-filter parameters carried; the clean address's canonical stays bare; chip/clear links and "popular selections" link it; the landing page's form submits to the category path |
| R-5 | Indexing (rulings OQ-2, A, B, C, OQ-3) | **Threshold owned by `seo`**: setting `seo.noindex_filtered_listings` (default `two_or_more_filters`), an optional `listings` member of the existing robots-policy answer, forwarded by the middleware; one storefront function for `/c/<key>` and `/catalog`: `noindex, follow` with no canonical and no alternates at ≥ 2 values, withdrawn with `seo` off. **No search setting** (C): `/search` is 217's (OQ-13); `/catalog?q=…` (same results, verified) is route-declared `noindex` whenever `q` is non-blank. Pagination canonical stays the first page (#2698 follow-up) |
| R-6 | Content (OQ-6) | Own title/description/heading; Page Builder intro and footer via a new zone `cms` fills; no `seo` override type |
| R-7 | Storefront data | Two cached, tagged storefront endpoints; backend in-process index invalidated by Redis pub/sub and category events; `StorefrontRevalidator` |
| R-8 | Sitemap (217) | `landing` source in `seoSitemapSourceRegistry`, built on `createSitemapChangeRelay()`; this module's own subscribers (its event, category membership) call `notify`; no edit to `seo` or 217's contracts |
| R-9 | Redirects (213) | Tracked `filter_landing_page` address source with `changedIds` (#2682); own change event, re-emitted on category events with the landing ids of the category's whole subtree (review S2); `classifyPaths` answers `live` only for a servable version (review S3, FR-032); 15-minute reconcile as the safety net |
| R-10 | Shadow warning | `urlRedirectRuleReadPort.rulesAtSources` (#2682), `degrades-without` |
| R-11 – R-13 | Admin, audit, file (OQ-8) | Two permissions, two palette actions; four Commands; one row per page × language, `filters` = signature grammar, no documents in the file, no delete by omission |
| R-14 | Off-state (rulings OQ-9, OQ-10) | As never installed; the activation control's description warns of the 404s; on by default and inert until a landing page exists; retirement through URL redirects documented |
| R-16 | Reachability | New `catalogCategoryReadPort.reachableStorefrontPaths` over 214's functions — the owner decides |
| R-17 | Neighbours | See *Cross-spec findings* |
| R-18 | Settings | `filter_landing_pages.enabled` only; the robots setting is `seo`'s |
| R-20 | Empty landing pages | `noindex, follow` from the page's own render; out of the sitemap and alternates through a 15-minute emptiness record (review S1) |

## Project Structure

### Documentation (this feature)

```text
specs/218-filter-landing-pages/
├── spec.md
├── plan.md                 # this file
├── research.md             # R-1 – R-20
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── admin-api.md
│   ├── storefront-api.md
│   ├── sources-and-events.md
│   ├── seo-listing-robots.md   # the seo-owned rule (ruling OQ-2)
│   └── csv-format.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code

```text
packages/contracts/src/
├── filter-landing-pages.ts            # NEW schemas, signature helpers, event, port interfaces
├── filter-landing-pages.vectors.ts    # NEW shared vectors
├── filter-landing-pages.test.ts       # NEW
├── storefront-cache-tags.ts           # + FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS
├── admin-contributions.ts             # + zone 'filter_landing_page.content.editor' and props
├── catalog.ts                         # + CatalogCategoryReadPort.reachableStorefrontPaths
├── seo.ts                             # PR-9: + optional robots-policy member, pure helpers
├── seo-listing-robots.vectors.ts      # PR-9: NEW shared vectors
└── index.ts                           # exports
# seo-sitemap.ts (spec 217) is consumed, never edited

packages/modules/filter_landing_pages/   # NEW module package @endora-commerce/mod-filter-landing-pages
├── package.json, tsconfig.json, README.md
├── i18n/{en,pl}.json
├── docs/filter-landing-pages.md        # English; Polish under docs/i18n/pl/…
└── src/
    ├── manifest.ts
    ├── migrations/                     # scaffolded by migration:new; index.ts
    ├── backend/
    │   ├── index.ts                    # composition: services, ports, routes, subscribers, boot hooks
    │   ├── entities/filter-landing-page.entity.ts, filter-landing-page-language.entity.ts
    │   ├── commands/filter-landing-page.commands.ts
    │   ├── services/
    │   │   ├── landing-page-writer.ts        # validation, uniqueness, limits
    │   │   ├── landing-page-index.ts         # per-channel in-process index + pub/sub
    │   │   ├── landing-page-addresses.ts     # paths via catalog port
    │   │   ├── landing-page-validity.ts      # attribute checks
    │   │   ├── landing-page-import.ts        # importRows / exportRows
    │   │   ├── sitemap-source.ts             # 217 contribution (relay + list)
    │   │   └── address-source.ts             # 213 contribution (incl. changedIds)
    │   ├── routes.admin.ts, routes.storefront.ts
    │   └── *.test.ts                         # co-located
    └── admin/
        ├── index.ts                    # routes, nav, zone host
        └── pages/FilterLandingPagesList.tsx, FilterLandingPageEditor.tsx

packages/modules/seo/                  # PR-9: manifest setting + description, i18n, robots-policy.ts, routes.ts, docs
packages/modules/catalog/src/backend/  # reachableStorefrontPaths on the category read port (+ test)
packages/modules/cms/src/admin/        # zones/FilterLandingPageContentEditor.tsx + contribution
packages/modules/import_export/src/backend/adapters/filter-landing-pages.ts  # + manifest edges

storefront/
├── app/(catalog)/c/[slug]/page.tsx                     # redirect, links (PR-4); listing metadata (PR-9)
├── app/(catalog)/catalog/page.tsx                      # PR-9: generateMetadata through listingMetadata (threshold + q rule)
├── lib/seo/listing-metadata.ts                         # PR-9: NEW — the one code path for both surfaces
# app/(catalog)/search/page.tsx is spec 217's (OQ-13, T050a); not edited here
├── app/(catalog)/c/[slug]/[landing]/page.tsx, seo.ts   # NEW
├── components/CategoryListing.tsx                      # NEW (extracted)
├── components/LandingPageLinks.tsx                     # NEW
├── components/FilterPanel.tsx                          # landingHref, formAction
├── lib/api/filter-landing-pages.ts                     # NEW
├── lib/seo/sitemap-routes.ts                           # (spec 217 T051) + '/c/[slug]/[landing]' — route table
├── lib/seo/crawler-policy.ts, robots-directive.ts      # PR-9: carry + forward the listing policy
├── middleware.ts                                       # PR-9: forward x-robots-filtered-listings
└── lib/i18n/messages/commerce.ts                       # popularSelections

backend/test/{contract,integration}/filter_landing_pages/   # API, off-state, channel isolation
backend/test/perf/filter_landing_pages/                     # SC-003, SC-006 benches
docs/docs/upgrading-an-instance/<release>.md (+ Polish)     # upgrade note
```

**Structure Decision**: one new module package under `packages/modules/`, tests co-located
(`specs/106-module-owned-tests/contracts/module-test-ownership.md` §2) plus contract and integration
suites under `backend/test/`; additive edits in `catalog`, `cms`, `import_export`, contracts and the
reference storefront; the robots rule in `seo` (PR-9).

## Delivery — reviewable pull requests

The core series ships together. **T000** creates `integration/218-filter-landing-pages` from
`origin/master`; PR-1 – PR-4, PR-8 and **PR-9** target it, each reviewed on its own, and one merge
request takes the whole into `master` after the backend suite (`backend-suite.yml`,
`workflow_dispatch`) ran on the integration branch (D-198 keeps it off pull requests). PR-9 is the
`seo` module's own PR: ruling OQ-2 ships its breaking change through this integration branch with this
release's upgrade note, but it depends on no landing-page PR and no landing-page PR depends on it.
PR-5 – PR-7 go to `master` afterwards, each as soon as its external dependency has merged, each with
its own docs fragment and changeset.

| PR | Owner module | Ships | Depends on | Target |
| --- | --- | --- | --- | --- |
| **PR-1** contracts + module core | `filter_landing_pages` (+ `catalog` port method) | contracts (schemas, signature + vectors, event, ports, cache tags, zone, catalog port method), module skeleton, manifest (permissions, activation, the OQ-9 description), migrations, entities, writer, Commands, admin API incl. validate and filterable attributes, `catalog.reachableStorefrontPaths`, off-state API tests | — (214's `category-storefront-paths.ts`: whichever lands first creates it) | integration |
| **PR-2** storefront API | `filter_landing_pages` | in-process index + pub/sub, storefront endpoints, category-event subscribers, `filter_landing_pages.changed.v1`, revalidator, channel-isolation tests | PR-1 | integration |
| **PR-3** admin UI | `filter_landing_pages` (+ `cms` zone) | list, editor, zone host, `cms` canvas contribution, palette actions, nav, breadcrumbs, i18n, designer review | PR-1 (PR-2 for paths in the editor) | integration |
| **PR-4** reference storefront | storefront | landing route (bare canonical, always indexable), category redirect and links, `CategoryListing` extraction, `LandingPageLinks`, route-table entry, SC-003 bench, SC-004 equivalence | PR-2; spec 214 merged | integration |
| **PR-8** docs (core) | `filter_landing_pages` | module page EN + PL, upgrade note EN + PL (landing sections), changesets completed | PR-1 – PR-4 | integration |
| **PR-9** listing robots policy | **`seo`** (+ contracts, storefront) | setting `seo.noindex_filtered_listings`, robots-policy `listings` member, schema + pure helpers + vectors, middleware header, `listingMetadata` used by the category and `/catalog` pages (threshold; plus the route-declared `/catalog?q=…` `noindex`), no canonical and no hreflang beside `noindex`, `seo` description, `seo` docs EN + PL, breaking upgrade-note section (filtered listings; `/catalog?q=…`; `/search` cited to 217), changeset | — | integration |
| **PR-5** sitemap source | `filter_landing_pages` | `landing` source on 217's relay, own subscribers, tests | core merged; spec 217's registry merged (217 PR-1 + PR-2) | master |
| **PR-6** automatic redirects | `filter_landing_pages` | address source incl. `changedIds`, redirect-shadow warning (`rulesAtSources`), tests | core merged; spec 213 PR-2 + PR-7 and the #2682 amendment merged | master |
| **PR-7** import/export | `filter_landing_pages` + `import_export` | read/command ports, `import_export` adapter, dry run, SC-006 bench | core merged | master |

No release gate on 213 is needed: landing pages are new, so no address existing before this feature
can break while 213's automatic redirects are absent. Until PR-5, landing pages are not in a sitemap
(the documentation says so).

## Cross-spec findings

1. **Spec 217 — no request left.** The first draft's two requests (append
   `filter_landing_pages.changed.v1` to `SITEMAP_SOURCE_CHANGE_EVENTS`; make `seo` subscribe by
   iterating it) are **withdrawn**: 217's current design has no list of events, `seo` subscribes to
   nothing for sources, and each source reports through `connect(notify)` /
   `createSitemapChangeRelay()` (`specs/217-sitemap-index/contracts/sitemap-sources.md` §1; 217 FR-081,
   research R-4). PR-5 edits no 217 file. As of `0da348f93c` a contributor must also register
   **unconditionally** — a present contributor without a source fails the channel's build — while
   off/absent are classified by `seo` from `sitemap_file.contributor_module_id` (copied forward and
   withheld / dropped); the interface is unchanged and now additive-only (217 research R-11, R-20).
2. **Spec 217 — route table.** `SITEMAP_DYNAMIC_ROUTES` still exists in 217's design, moved to
   `storefront/lib/seo/sitemap-routes.ts` (217 T051) as the storefront's route table that
   `check:storefront-indexability` reconciles. The landing **route** (PR-4) adds `'/c/[slug]/[landing]'`
   there (or to `storefront/app/sitemap.ts` if 217 PR-4 has not landed). This is the route's
   obligation, not the sitemap source's, so it is consistent with 217's "no storefront edit for a
   contributed type".
3. **Spec 217 / PR-9 — shared files.** 217 T057a/T057b rewrite `seo`'s description and
   `module.description`, and 217 T057 edits `storefront/lib/seo/crawler-policy.ts`; PR-9 edits both.
   Whichever lands second keeps the other's clause and member (research R-17).
4. **Spec 213 — reading ids from change events.** Settled: `UrlAddressSource.changedIds(event,
   payload)` of 213's contract (T089a), which replaced the `entityIdsFrom` the #2682 amendment proposed; PR-6 implements it over `landingPageIds`; the
   15-minute reconcile stays the safety net.
5. **Spec 217 — `/search`** (217 at `0da348f93c`, ruling OQ-13). The search page is `noindex, follow`
   with no canonical and no alternates in every state, declared by its route (217 T050a, T051), held by
   `check:storefront-indexability`, absent from the sitemap and from `llms.txt`. Hence ruling C: PR-9
   adds no search setting and does not touch the search page; the upgrade note cites 217 for it.
6. **Spec 214** — no conflict: `/c/<key>/…` was left free for this feature; one additive
   `catalogCategoryReadPort` method wraps 214's internal functions.

## Risks

- **Rulings OQ-2, A, B and C are breaking**: every upgraded instance with `seo` on drops the canonical
  and hreflang and adds `noindex, follow` on category and catalogue states with two or more filter
  values (mitigated by the setting at `never`); every instance does the same on `/catalog?q=…`, with no
  setting (route-declared, as 217 does for `/search`). The upgrade note (T111) announces both and cites
  217 for the search page.
- **217 in review**: PR-5 is designed against `sitemap-sources.md` at `0da348f93c`; a change to the
  interface before 217 merges re-opens T060/T060a/T061 only.
- **Stale storefront cache** after an attribute change (no event): up to 5 minutes (Data Cache) of a
  link or redirect to a page now "needs attention" (which answers 404). Accepted, documented.
- **Category page latency**: one more fetch; cached and tagged; SC-003 bench gates PR-4.
- **217/213 ordering**: PR-5/PR-6 wait for their dependencies; the core is useful without them.

## Follow-ups (not in this feature)

- Numbered pagination with self-canonical pages — issue #2698 (ruling OQ-3, alternative a).
- A Polish/English label for `landing` on the SEO admin card (217 FR-082), in `seo`.
- An admin action converting landing pages into URL redirect rules (OQ-9 alternative b).
- A "Landing pages" record tab on the category screen; an admin global-search provider.
- Per-page robots (#2689) for landing pages.

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| New module | Own switch, own domain (research R-1) | `seo` / `catalog` / `cms` each break XVII or ownership |
| Additive edits in `catalog`, `cms`, `import_export`, contracts | Reachability belongs to `catalog`; the Page Builder canvas to `cms`; the file grammar to `import_export` | Re-deriving reachability here duplicates a rule that has diverged before; importing the page builder couples to a switchable owner |
| The threshold rule in `seo` (PR-9) | Rulings OQ-2 (b), B: it must apply whether landing pages are on or not; `seo` owns crawler policy | `filter_landing_pages` (ruled out); `catalog` (research R-5); a search switch (ruled out by C) |
| One route-table line (`SITEMAP_DYNAMIC_ROUTES`) | `check:storefront-indexability` requires every indexable route there | None: it is how the storefront declares an indexable route |

No new runtime, dev or workspace dependency.

## Handoff to `endora-commerce-dev`

Start with T000, then PR-1 and — in parallel, in `seo` — PR-9 (tasks.md Phase 11). Read first: this
plan, research R-2 – R-9 (R-5 for PR-9), `contracts/`, `specs/217-sitemap-index/contracts/sitemap-sources.md`
(before PR-5, re-read at 217's merged head),
`specs/conventions/module-composition.md`, `module-admin-surfaces.md`, `module-activation.md`,
`module-migrations.md`, `module-i18n.md`, `audit-state.md`, `contract-surface.md`, and spec 214's
`contracts/storefront-api.md` and `contracts/ports-and-events.md` §4. Scaffold migrations with
`pnpm --filter backend run migration:new` (never pick a number); run `composer:generate`,
`manifests:generate` and `pnpm install --lockfile-only` in the PR that adds the package. Every PR ends
with typecheck, lint, targeted tests and `pnpm --filter '!backend' run test` for the packages touched.
