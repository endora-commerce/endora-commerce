# Implementation Plan: Sitemap index per sales channel, split by type, without the 5 000-product cap

**Branch**: `feat/217-sitemap-index` | **Date**: 2026-12-17 | **Spec**: `specs/217-sitemap-index/spec.md`
**Input**: Feature specification from `specs/217-sitemap-index/spec.md` (issue #2667)
**Owner rulings**: OQ-1 – OQ-8 recorded 2026-12-17 (`spec.md` § *Owner rulings*, made on the owner's
behalf; breaking changes accepted now, while adoption is low), with the declared-registry (FR-081) and
central-filter (FR-028) requirements and the off-state warnings (FR-073, FR-074).

## Summary

Make `seo` the single generator of every channel's sitemap and turn it into a **sitemap index** of
root-level files split by type (`products`, `categories`, `cms`, `blog`; `landing` reserved for spec
218) and chunked at 10 000 URLs (hard limits 50 000 / 50 MB). The pages are enumerated by the modules
that own them through a new **declared** contribution registry, `seoSitemapSourceRegistry` (`catalog`,
`cms`, `blog`), which is the only place types come from — no list of types or change events exists
anywhere, and each contributor reports its own changes through the source it registered. `seo` applies
crawler policy **centrally to every source** (closed / `noindex` channel, spec 213's public redirect
filter, a hook for #2689, de-duplication), renders, stores generations in Postgres and serves them
without ever generating on the request path. A BullMQ worker builds channels in full (on demand, on
channel-wide changes, every 6 h) and re-renders only dirty parts on contributor-reported changes. The storefront deletes `app/sitemap.ts` (the
5 000 cap) and proxies the backend's files, rendering only its own fixed pages; `robots.txt` and
`llms.txt` name each channel's index on its own host. Entries carry the entity's real `lastmod` (a
stated data source per type; never "now"), the page head's `hreflang` alternates and, for products,
the main image as an absolute public URL. Switching `seo` off withdraws the sitemap, and its module
description and documentation say so in English and Polish. Details: `research.md` R-1 – R-18.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2
**Primary Dependencies**: Fastify, MikroORM (PostgreSQL), Zod, ioredis, BullMQ (backend); Next.js 15
Route Handlers and `rewrites` (storefront); React 19 + admin-kit (admin). **No new dependency.**
**Storage**: PostgreSQL (`sitemap_channel_state`, `sitemap_file`; `sitemap_cache` dropped); Redis sets
for dirty marks; BullMQ queue `seo-sitemap`
**Testing**: Vitest (co-located module tests, `backend/test/{contract,integration,perf}/seo/`,
`storefront/test/seo/`), admin component tests
**Target Platform**: Linux server (API + worker roles), Next.js storefront
**Project Type**: web (backend modules + storefront + admin)
**Performance Goals**: SC-002 full build of 500 000 products × 3 languages ≤ 10 min, ≤ 256 MB peak
growth; SC-003 one-entity change visible ≤ 2 min p95; SC-004 index < 100 ms, 10 000-URL file < 500 ms
p95 at the backend
**Constraints**: never generate on a crawler request when a queue exists; atomic generation swap;
no file over 50 000 URLs / 52 428 800 bytes; no URL an anonymous visitor cannot open
**Scale/Scope**: 4 modules touched (`seo`, `catalog`, `cms`, `blog`), contracts, storefront, admin,
docs EN + PL

## Constitution Check

*GATE: checked before Phase 0 and re-checked after Phase 1.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | Owners enumerate their own pages and report their own changes through a `seo`-owned declared contribution registry (`contributes-to`; `notify` travels inside the contribution, no new edge); `seo` stops reading catalogue/CMS internals for the sitemap; no cross-module imports; category source uses catalog-internal 214 functions from inside `catalog`. |
| II API-first | Pass | Zod schemas in `packages/contracts/src/seo-sitemap.ts` and `seo.ts` first (`contracts/`); additive; the legacy route's meaning change is breaking by owner ruling OQ-2 and is announced as such in the changeset and the upgrade note, with the adaptation for a proxying custom storefront. |
| III TDD (NN) | Pass | `tasks.md` puts a failing test before every implementation task; every FR traces to a test (traceability table in `tasks.md`). |
| IV YAGNI / deps | Pass | No new dependency; no new setting; no nested index; no gzip-at-rest; per-language split rejected (OQ-1). |
| V / VI / VIII | Pass | TypeScript; names follow conventions (`sitemap_file`, `seoSitemapSourceRegistry`, `blog.content_changed.v1`); all artefacts English, docs EN + PL. |
| VII SEO & performance | Pass | Removes the 5 000 cap; protocol limits enforced; accurate `lastmod`; head-consistent alternates; storefront routes stay server-rendered Route Handlers; crawler requests never wait for generation. |
| IX UI reuse | Pass | Existing card extended with admin-kit `Table`, `Collapsible`, `Badge`, `Alert`; no new primitive. |
| X Queue consumers | Pass | BullMQ worker + Job Scheduler through `ctx.worker`, the `rfq-notification-delivery-worker.ts` pattern. |
| XI Tenancy (NN) | Pass | Sitemaps are public per-channel data, `@GlobalEntity()` like `sitemap_cache`; no organisation path exists or is needed; anonymous audience only. |
| XII Channel scoping (NN) | Pass | Membership through `entityIdsInChannelSubquery` / `listCategoryStorefrontPaths` (sanctioned accessors), channel from the request scope. |
| XIII Command Bus (NN) | Pass | No domain write: generation is a derived cache (`command-coverage-ignore` with reason, as today); admin "rebuild" enqueues only. |
| XIV Extensibility | Pass | Declared registry: spec 218 contributes a type, with its own change reporting, without changing `seo`, the contracts, the storefront or the admin (FR-081; T007, T007a, T019a). |
| XV Untouched core | Pass | An overlay can contribute a source through the registry. |
| XVI Palette | Pass | Existing `open-seo` action, keywords extended. |
| XVII Toggleable (NN) | Pass | `seo` off ⇒ no sitemap anywhere (OQ-3), worker gated, `notify` inert; the activation control's description and the docs warn that discoverability goes with it (FR-073, FR-074); contributor off ⇒ its type withheld at serve time and its subscribers gated; `url_redirects` `degrades-without`; nothing deleted on off. Off-state tests in every PR that adds a surface. |

**Post-design re-check** (after the owner rulings of 2026-12-17): unchanged — Pass. No violation to
justify. The rulings removed a hand-kept event list from the contracts (simpler surface) and added no
dependency, setting, table or permission.

## Project Structure

### Documentation (this feature)

```text
specs/217-sitemap-index/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── sitemap-sources.md
│   ├── storefront-sitemap-api.md
│   └── admin-api.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/contracts/src/
├── seo-sitemap.ts                     # NEW: registry + source types, events, schemas, renderSitemapIndex, name regexes
└── seo.ts                             # crawler files `sitemapUrl`; admin status schema extended
packages/modules/seo/
├── src/manifest.ts                    # errorCodes SITEMAP_NOT_BUILT; degrades-without url_redirects; description (OQ-3 warning); palette keywords
├── src/backend/index.ts               # registry, worker, scheduler, subscriptions, services
├── src/backend/entities/              # sitemap-channel-state.entity.ts, sitemap-file.entity.ts (sitemap-cache removed)
├── src/backend/services/
│   ├── sitemap-source-registry.ts     # NEW: declared registry; binds each source's notify
│   ├── sitemap-renderer.ts            # NEW: urlset/index XML, limits
│   ├── sitemap-build.service.ts       # NEW: full build, generations, part render, central filters (every source)
│   ├── sitemap-dirty.ts               # NEW: Redis marks written by the bound notify
│   ├── sitemap-serve.service.ts       # NEW: manifest, file, legacy index, admin status
│   └── sitemap-generator.service.ts, sitemap-staleness.ts   # REMOVED (logic moves to catalog source / dirty)
├── src/backend/workers/sitemap-worker.ts   # NEW: queue, scheduler, processors
├── src/backend/routes.ts              # public + admin routes
├── src/migrations/<timestamp>_seo_sitemap_index.ts   # scaffolded by migration:new
├── src/admin/pages/SeoPage.tsx        # card
├── i18n/{en,pl}.json (incl. `module.description`), docs/seo.md (+ Polish copy)
packages/modules/catalog/src/backend/
├── services/sitemap-sources.ts        # NEW: products + categories sources (each with its change relay)
├── services/category-storefront-paths.ts   # spec 214 §4 (create if neither 213 nor 214 landed)
└── index.ts, ../manifest.ts           # boot contribution, own ctx.subscribe → notify, contributes-to
packages/modules/cms/src/backend/services/cms-sitemap-source.ts (+ index.ts, manifest.ts)
packages/modules/blog/src/backend/services/blog-sitemap-source.ts, blog-content-events.ts (+ index.ts, manifest.ts)
storefront/
├── app/sitemap.ts                     # REMOVED
├── app/sitemap.xml/route.ts           # NEW
├── app/seo-sitemaps/[file]/route.ts   # NEW
├── lib/seo/sitemap-routes.ts          # NEW home of SITEMAP_STATIC_ROUTES / SITEMAP_DYNAMIC_ROUTES
├── lib/seo/sitemap-proxy.ts           # NEW
├── lib/seo/robots-system-rules.ts, robots-txt.ts, llms-txt-base.ts, crawler-policy.ts, robots-directive.ts
├── app/reserved-segments.ts, middleware.ts, next.config.js
backend/scripts/check-storefront-indexability.ts (+ its test)
backend/test/{contract,integration,perf}/seo/…
docs: packages/modules/{seo,catalog,cms,blog,sales_channels}/docs + docs/i18n/pl/… + upgrade note
```

**Structure Decision**: extend `seo` (it owns sitemaps, robots and `llms.txt` today); no new module.
Owners contribute sources (Principle I).

## Decisions (one line each; full text in research.md)

| # | Decision |
| --- | --- |
| R-1 | Backend `seo` is the single generator; storefront proxies its files and renders only `sitemap-pages.xml`; `app/sitemap.ts` deleted. |
| R-2 | Index at `/sitemap.xml`, files at the host root `/sitemap-<type>-<n>.xml`, 10 000 URLs target, 50 000 / 50 MB enforced, no per-language split, no changefreq/priority. |
| R-3 | Pre-built by a BullMQ worker into Postgres generations, atomic flip, served stale-while-building; inline build only without a queue. |
| R-4 | Incremental: id-keyset parts, Redis dirty sets drained by a debounced job, re-render only affected parts, hash-gated `lastmod`; 6 h full reconcile. Changes are reported by each contributor through `connect(notify)` from its own subscriptions — no event list. |
| R-5 | Declared registry `seoSitemapSourceRegistry`; `catalog` (products, categories), `cms`, `blog` contribute; spec 218 adds `landing` with no edit here. Three hand-kept lists of the first draft removed. |
| R-6 | Pipeline: owner reachability → **central, every source**: channel gate (closed/noindex) → 213 public-redirect filter → #2689 hook → dedup. |
| R-7 | `lastmod` = the entity's real modification time, a stated column per type; never "now"; not moved by SEO meta (216) or reviews (215) (OQ-5). |
| R-8 | Alternates = the page head's set incl. `x-default`; never across channels; all languages of an entity in one file (OQ-1). |
| R-9 | Products carry their main image only, absolute, only when publicly reachable (OQ-4). |
| R-10 | Crawler files gain `sitemapUrl`; `robots.txt`/`llms.txt` use it per channel host. |
| R-11 | Off-state: seo off ⇒ 404 + no Sitemap line, and the description and docs warn so (OQ-3); blog off ⇒ type withheld at once; url_redirects off ⇒ rebuild without filter. |
| R-12 | Streaming per part, keyset queries; bench gates SC-002 – SC-004. |
| R-13 | Known addresses keep answering (index at same URL); `sitemap_cache` dropped; legacy backend route answers the index (OQ-2, Breaking for proxying custom storefronts). |
| R-14 | Admin card: state, files, duplicate-host warning, async rebuild; no new permission. |
| R-15 | Storefront Route Handlers + `beforeFiles` rewrite; reserved segments, protected paths, robots matcher updated. |
| R-16 | No new check; indexability check repointed. |
| R-17 | No new dependency, no new setting. |
| R-18 | 213 T060/T062 (storefront filter in `app/sitemap.ts`) are carried by the central filter if landed, dropped if not; 213's files not edited here. |

## Consistency with sibling features

- **`specs/213-url-redirects/`**: FR-024 = 213 FR-038 with ruling R2 (public rules only; lazy-rule
  sources over live pages stay listed), applied **centrally to every source** (FR-028); same
  `redirectSources` port and `degrades-without` edge; 213's `rules.changed.v1` / `map.compiled.v1`
  trigger a channel rebuild (213 FR-039). **Parity T059 holds by construction**: the storefront no
  longer filters on its own. 213's T060/T062 adapt `storefront/app/sitemap.ts`, which this feature's
  PR-4 deletes: if they have landed when PR-4 is implemented, their behaviour is carried by the central
  filter and the file is deleted; if they have not, they are dropped (research R-18, task T055a). 213
  T061 targets this feature's pipeline step if 217 PR-1 lands first (tasks T019). `PROTECTED_PATHS`
  gains the file pattern. This feature edits none of 213's files.
- **214 (category URL keys)**: effective `/c/<key>` per channel × language through
  `listCategoryStorefrontPaths`; alternates per language with `x-default`; legacy spellings never
  listed (214 OQ-5 (4) test extended to the new files); membership filter kept, now intersected with
  reachability (ruling OQ-6), coherent with #2680 either way; 214 T028's edits to
  `sitemap-generator.service.ts` move to the catalog category source (tasks T014).
- **215 (reviews)**: no review URLs (`?reviewsPage=N` on the PDP, product canonical); reviews do not move
  `lastmod`.
- **216 (SEO import/export)**: no sitemap effect, as 216 R-12 states; SEO overrides do not move `lastmod`;
  #2689's per-page `noindex` slots into the pipeline's indexability step (FR-026).
- **218 (landing pages, #2668)**: contributes a `landing` source to the declared registry and reports
  its own changes through the source's `notify`; no edit to `seo`, the contracts, the storefront or the
  admin (FR-080, FR-081). A Polish/English label for `landing` on the admin card is optional copy
  (FR-082).

## Delivery (phases → PRs; details in tasks.md)

| PR | Ships | Depends on |
| --- | --- | --- |
| PR-1 | contracts, `seo` registry + tables + migration + renderer + full build + worker + public/legacy routes, `catalog` and `cms` sources, crawler-files `sitemapUrl`; old generator removed | — |
| PR-2 | incremental dirty rendering, events, channel-wide triggers, 500k bench | PR-1 |
| PR-3 | `blog` source and `blog.content_changed.v1` | PR-1 |
| PR-4 | storefront: routes, rewrite, pages file, robots/llms, removal of `app/sitemap.ts`, indexability check | PR-1 (PR-3 for the blog index) |
| PR-5 | admin card, i18n, palette keywords | PR-1 |
| PR-6 | docs EN + PL, upgrade note, final verification | all |

PR-1 and PR-4 must ship in the **same release** (the legacy route's breaking change and the
storefront's switch are announced by one upgrade note); PR-2 must merge before a release that claims
SC-003. The OQ-3 description change (T057a, T057b) ships in PR-4, the PR from which switching `seo` off
withdraws the storefront's sitemap and its `Sitemap:` line; its documentation warning (T067a, T068a)
ships in PR-6, inside the same release.

## Complexity Tracking

No constitution violation; **no new runtime dependency** (the default answer holds). Nothing to justify.

## Follow-ups (not in scope)

- #2689 per-page `noindex` implements the indexability step.
- #2680 category visibility alignment — no sitemap change needed either way.
- Relax `seo`'s binding edge on `cms` now that CMS pages are a contribution (the meta-tag resolver still
  reads `cmsPageReadPort`).
- `llms.txt` page lists through the same source registry (spec 213 R-11 noted the same filter gap).
