# Implementation Plan: Filter landing pages — indexable filter combinations per sales channel and language

**Branch**: `feat/218-filter-landing-pages` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/218-filter-landing-pages/spec.md`; GitHub issue #2668.
**Measured against**: `origin/master` `84b4071b9e`; `specs/214-category-url-keys/` on
`origin/feat/214-category-url-keys` (PR #2679); `specs/217-sitemap-index/` on
`origin/feat/217-sitemap-index` `399ce1d7d8` (PR #2696). Every file cited was read at those commits.
**Owner questions**: OQ-1 – OQ-10 (spec.md § *Questions for the owner*). The design follows each
recommendation; tasks depending on one are tagged `[OQ-n]`, so an override touches only them.

## Summary

Operators define **filter landing pages**: on one sales channel, a category plus 1–8 attribute
values, with one version per channel language carrying a slug, title, meta description, heading and
two Page Builder documents (introduction, footer). A version is served by the reference storefront at
`/<prefix>/c/<category effective key>/<slug>` with a self canonical, hreflang alternates and
"index, follow"; the query form of the same state redirects permanently to it; chip and clear links and
a "popular selections" block link it; every other state keeps canonicalising to its category, and
states with two or more active filter values carry `noindex, follow` behind a per-channel setting
(default on). Pagination keeps canonicalising to the first page (cursor pagination). Landing pages are
a contributed `landing` type of spec 217's sitemap and a tracked entity type of spec 213's address
registry, so slug and category-key changes leave one-hop redirects. A new module
`filter_landing_pages` owns it all; `catalog` gains one additive read-port method, `cms` one zone
contribution, `import_export` one adapter. No new dependency.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2 (backend), Next.js 15 / React 19 (storefront), React 19 + Vite (admin)
**Primary Dependencies**: the existing stack only (Fastify, MikroORM, Zod, ioredis); no new runtime, dev or workspace dependency
**Storage**: PostgreSQL — two module tables (`filter_landing_pages`, `filter_landing_page_languages`); Redis pub/sub channel `b2b:filter_landing_pages:changed`
**Testing**: Vitest (contracts, backend unit/contract/integration, module co-located tests, storefront, admin)
**Target Platform**: Linux server (API), Next.js storefront, admin SPA
**Project Type**: web application (monorepo: module package + contracts + storefront + admin)
**Performance Goals**: category render with landing pages adds ≤ 20 ms p95 (SC-003); 10 000-row dry run < 60 s (SC-006)
**Constraints**: off ⇒ storefront answers identical to "never installed" (SC-004); one-hop redirects everywhere (FR-013, FR-014); channel-scoped, fail-closed reads (XII)
**Scale/Scope**: ≤ 20 000 landing pages per channel; tens per category; ≤ 8 filter values per page

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1 design — passes.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | All state in `filter_landing_pages` (research R-1). Cross-module only through ports (`catalogCategoryReadPort` incl. one additive method, `catalogAttributeReadPort`, `catalogProductFilterPort`, `urlRedirectRuleReadPort`), two contribution registries (217's `seoSitemapSourceRegistry`, 213's `urlAddressSourceRegistry`), an admin zone filled by `cms`, and two published ports consumed by `import_export`. No table of another module is read. |
| II API-first | Pass | `packages/contracts/src/filter-landing-pages.ts` (schemas, signature helpers + vectors, event, ports), `storefront-cache-tags.ts`, `admin-contributions.ts` (zone), `catalog.ts` (port method), `seo-sitemap.ts` (constant append) written first; additive only, with changesets. |
| III TDD (NN) | Pass | Every phase opens with failing tests; FR → test map in tasks.md; shared signature vectors run by contracts, backend and storefront. |
| IV YAGNI / deps | Pass | No dependency. No price ranges, no numbered pagination, no import undo, no record tab, no `seo` override type, no middleware map (research R-3 – R-7, R-13). |
| V / VI / VIII | Pass | Module id `filter_landing_pages` (plural snake_case), tables plural snake_case, permission codes `filter_landing_pages:*`, Command actions `filter_landing_page.*`, URL paths kebab-case (`/filter-landing-pages`), English artefacts; `check:naming`, `check:language`. |
| VII SEO / performance | Pass | Server-rendered landing pages with canonical, hreflang, JSON-LD, OG; one-hop redirects; `noindex, follow` on facet states (OQ-2); sitemap entries with alternates; SC-003 bench gates PR-4. |
| IX UI reuse | Pass | Admin-kit data table, saved views, kit fields, the existing category tree picker, `ContentLanguageTabs`, the CMS Page Builder canvas through a zone; storefront reuses `FilterPanel`, `CategoryContent`, `Pagination`, `ProductGrid` (listing body extracted, not duplicated). Designer review before PR-3 merges. |
| X Queues | Pass | No long-running work of its own: imports run inside the import/export centre's existing job; sitemap rendering is 217's worker; reconcile is 213's. Subscribers are `ctx.subscribe`. |
| XI Tenancy (NN) | Pass | `@GlobalEntity()` tables (channel configuration); the storefront listing uses the existing audience-aware call; subscribers under `enterSystemScope`; no tenant-scoped data touched, no "no-organization" path. |
| XII Channel scoping (NN) | Pass | Every storefront read resolves the channel and filters by it, unresolved ⇒ 404; membership through the sanctioned accessor and catalog's port; cross-channel tests (T021, T041). |
| XIII Command Bus (NN) | Pass | create / update / delete / import are Commands with values (global entity); Page Builder documents recorded as size + hash (research R-12). Index rebuilds and revalidation are derived state, not writes. |
| XIV Entity-agnostic | Pass | Attribute-driven filters; entity-agnostic registries; no bespoke columns elsewhere. |
| XV Untouched core | Pass | No deployment names; an overlay can add landing pages through the API or the file. |
| XVI Palette | Pass | Two actions (list, new). |
| XVII Toggleable (NN) | Pass | Deactivatable, default on (OQ-10). Off ⇒ routes 503; storefront presence check ⇒ landing 404, category identical to today (SC-004); sitemap type withheld; 213 targets unknown, not purged; import entity withdrawn; subscribers and work hooks gated; admin absent; nothing deleted (research R-14, OQ-9). |

*Performance & Scale Targets*: unaffected adversely; SC-003 measured before PR-4 merges.

## Decisions (summary of research.md)

| # | Question | Decision |
| --- | --- | --- |
| R-1 | Owner (OQ-7) | New module `filter_landing_pages`; binding only on non-deactivatable `auth`, `catalog`, `settings` |
| R-2 | Address (OQ-1) | `/c/<effective category key>/<slug>`, slug unique per channel × category × language; storefront route `c/[slug]/[landing]`; 214's `categoryForKey` then this module's resolve; one hop by construction |
| R-3 | Filters (OQ-4) | 1–8 option/boolean values over ≤ 4 filterable attributes; brand is an attribute; no price range; canonical signature shared by contracts, backend, storefront, file |
| R-4 | Query form (OQ-5) | Permanent redirect (308) to the clean address, non-filter parameters carried; chip/clear links and "popular selections" link it; the landing page's form submits to the category path |
| R-5 | Indexing (OQ-2, OQ-3) | Setting `noindex_filtered_listings` default `two_or_more_filters` (values + price bound); pagination canonical stays the first page |
| R-6 | Content (OQ-6) | Own title/description/heading; Page Builder intro and footer via a new zone `cms` fills; no `seo` override type |
| R-7 | Storefront data | Two cached, tagged storefront endpoints; backend in-process index invalidated by Redis pub/sub and category events; `StorefrontRevalidator` |
| R-8 | Sitemap (217) | Contributed `landing` source; `filter_landing_pages.changed.v1` appended to `SITEMAP_SOURCE_CHANGE_EVENTS` |
| R-9 | Redirects (213) | Tracked `filter_landing_page` address source; own change event, re-emitted on category events with landing ids |
| R-10 | Shadow warning | `urlRedirectRuleReadPort.rulesAtSources` (#2682), `degrades-without` |
| R-11 – R-13 | Admin, audit, file (OQ-8) | Two permissions, two palette actions; four Commands; one row per page × language, `filters` = signature grammar, no documents in the file, no delete by omission |
| R-14 | Off-state (OQ-9, OQ-10) | As never installed; on by default; retirement through URL redirects documented |
| R-16 | Reachability | New `catalogCategoryReadPort.reachableStorefrontPaths` over 214's functions — the owner decides |
| R-17 | Neighbours | See *Cross-spec findings* |

## Project Structure

### Documentation (this feature)

```text
specs/218-filter-landing-pages/
├── spec.md
├── plan.md                 # this file
├── research.md             # R-1 – R-19
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── admin-api.md
│   ├── storefront-api.md
│   ├── sources-and-events.md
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
├── seo-sitemap.ts                     # (spec 217) + 'filter_landing_pages.changed.v1'
└── index.ts                           # exports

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
    │   │   ├── sitemap-source.ts             # 217 contribution
    │   │   └── address-source.ts             # 213 contribution
    │   ├── routes.admin.ts, routes.storefront.ts
    │   └── *.test.ts                         # co-located
    └── admin/
        ├── index.ts                    # routes, nav, zone host
        └── pages/FilterLandingPagesList.tsx, FilterLandingPageEditor.tsx

packages/modules/catalog/src/backend/  # reachableStorefrontPaths on the category read port (+ test)
packages/modules/cms/src/admin/        # zones/FilterLandingPageContentEditor.tsx + contribution
packages/modules/import_export/src/backend/adapters/filter-landing-pages.ts  # + manifest edges

storefront/
├── app/(catalog)/c/[slug]/page.tsx                     # redirect, robots, links
├── app/(catalog)/c/[slug]/[landing]/page.tsx, seo.ts   # NEW
├── components/CategoryListing.tsx                      # NEW (extracted)
├── components/LandingPageLinks.tsx                     # NEW
├── components/FilterPanel.tsx                          # landingHref, formAction
├── lib/api/filter-landing-pages.ts                     # NEW
├── lib/seo/sitemap-routes.ts                           # (spec 217) + '/c/[slug]/[landing]'
└── lib/i18n/messages/commerce.ts                       # popularSelections

backend/test/{contract,integration}/filter_landing_pages/   # API, off-state, channel isolation
backend/test/perf/filter_landing_pages/                     # SC-003, SC-006 benches
docs/docs/upgrading-an-instance/<release>.md (+ Polish)     # upgrade note
```

**Structure Decision**: one new module package under `packages/modules/`, tests co-located
(`specs/106-module-owned-tests/contracts/module-test-ownership.md` §2) plus contract and integration
suites under `backend/test/`; additive edits in `catalog`, `cms`, `import_export`, contracts and the
reference storefront.

## Delivery — reviewable pull requests

The module is on by default and its storefront phase changes robots directives (OQ-2), so the core
series ships together. **T000** creates `integration/218-filter-landing-pages` from `origin/master`;
PR-1 – PR-4 and PR-8 target it, each reviewed on its own, and one merge request takes the complete core
into `master` after the backend suite (`backend-suite.yml`, `workflow_dispatch`) ran on the integration
branch (D-198 keeps it off pull requests). PR-5 – PR-7 go to `master` afterwards, each as soon as its
external dependency has merged, each with its own docs fragment and changeset.

| PR | Ships | Depends on | Target |
| --- | --- | --- | --- |
| **PR-1** contracts + module core | contracts (schemas, signature + vectors, event, ports, cache tags, zone, catalog port method), module skeleton, manifest (permissions, settings, activation), migrations, entities, writer, Commands, admin API incl. validate and filterable attributes, `catalog.reachableStorefrontPaths`, off-state API tests | — (214's `category-storefront-paths.ts`: whichever lands first creates it) | integration |
| **PR-2** storefront API | in-process index + pub/sub, storefront endpoints, category-event subscribers, `filter_landing_pages.changed.v1`, revalidator, listing policy, channel-isolation tests | PR-1 | integration |
| **PR-3** admin UI | list, editor, zone host, `cms` canvas contribution, palette actions, nav, breadcrumbs, i18n, designer review | PR-1 (PR-2 for paths in the editor) | integration |
| **PR-4** reference storefront | landing route, category redirect/robots/links, `CategoryListing` extraction, `LandingPageLinks`, route table entry, SC-003 bench, SC-004 equivalence | PR-2; spec 214 merged | integration |
| **PR-8** docs (core) | module page EN + PL, upgrade note EN + PL (storefront section, OQ-2 behaviour change), changesets completed | PR-1 – PR-4 | integration |
| **PR-5** sitemap source | `landing` source, constant append, tests | core merged; spec 217 PR-1 + PR-2 merged | master |
| **PR-6** automatic redirects | address source, redirect-shadow warning (`rulesAtSources`), tests | core merged; spec 213 PR-2 + PR-7 and issue #2682 merged | master |
| **PR-7** import/export | read/command ports, `import_export` adapter, dry run, SC-006 bench | core merged | master |

No release gate on 213 is needed: landing pages are new, so no address existing before this feature
can break while 213's automatic redirects are absent. Until PR-5, landing pages are not in a sitemap
(the documentation says so).

## Cross-spec findings (to report to the owners of 213 and 217)

1. **Spec 217 — subscription shape.** 217 T033 reads "one static `ctx.subscribe` per event name". For
   218's append to `SITEMAP_SOURCE_CHANGE_EVENTS` to change no `seo` file, `seo` must subscribe by
   iterating the constant. If it does not, PR-5 adds one line to
   `packages/modules/seo/src/backend/index.ts` (T061 handles both cases).
2. **Spec 217 — route table.** `SITEMAP_DYNAMIC_ROUTES` gains `'/c/[slug]/[landing]'`; required by
   `check:storefront-indexability` for any indexable route; it lives in the file 217 creates (or in
   `storefront/app/sitemap.ts` if PR-4 lands first).
3. **Spec 213 — reading ids from change events.** 213 does not define how its fast path reads a
   source's entity ids from a `changeEvents` payload. 218 emits its own event with `landingPageIds`
   (and re-emits on category events) and suggests `UrlAddressSource.entityIdsFrom(eventName, payload)`;
   without it, SC-005 holds within 213's 15-minute reconcile instead of seconds.
4. **Spec 214** — no conflict: `/c/<key>/…` was left free for this feature; one additive
   `catalogCategoryReadPort` method wraps 214's internal functions.

## Risks

- **OQ-2 default** changes robots on existing filtered listings at upgrade; mitigated by the upgrade
  note and the setting (`never`).
- **Stale storefront cache** after an attribute change (no event): up to 5 minutes (Data Cache) of a
  link or redirect to a page now "needs attention" (which answers 404). Accepted, documented.
- **Category page latency**: one more fetch; cached and tagged; SC-003 bench gates PR-4.
- **217/213 ordering**: PR-5/PR-6 wait for their dependencies; the core is useful without them.

## Follow-ups (not in this feature)

- Numbered pagination with self-canonical pages (OQ-3 alternative a).
- An admin action converting landing pages into URL redirect rules (OQ-9 alternative b).
- A "Landing pages" record tab on the category screen; an admin global-search provider.
- Per-page robots (#2689) for landing pages.

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| New module | Own switch, own domain (research R-1) | `seo` / `catalog` / `cms` each break XVII or ownership |
| Additive edits in `catalog`, `cms`, `import_export`, contracts | Reachability belongs to `catalog`; the Page Builder canvas to `cms`; the file grammar to `import_export` | Re-deriving reachability here duplicates a rule that has diverged before; importing the page builder couples to a switchable owner |
| Edits in files spec 217 creates (constant, route table) | 217's design requires the append; the indexability check requires the route | No alternative within 217's design (see *Cross-spec findings*) |

No new runtime, dev or workspace dependency.

## Handoff to `endora-commerce-dev`

Start with T000 and PR-1 (tasks.md). Read first: this plan, research R-2 – R-9, `contracts/`,
`specs/conventions/module-composition.md`, `module-admin-surfaces.md`, `module-activation.md`,
`module-migrations.md`, `module-i18n.md`, `audit-state.md`, `contract-surface.md`, and spec 214's
`contracts/storefront-api.md` and `contracts/ports-and-events.md` §4. Scaffold migrations with
`pnpm --filter backend run migration:new` (never pick a number); run `composer:generate`,
`manifests:generate` and `pnpm install --lockfile-only` in the PR that adds the package. Every PR ends
with typecheck, lint, targeted tests and `pnpm --filter '!backend' run test` for the packages touched.
