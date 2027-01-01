# Implementation Plan: Sitemap index per sales channel, split by type, without the 5 000-product cap

**Branch**: `feat/217-sitemap-index` | **Date**: 2026-12-17 | **Spec**: `specs/217-sitemap-index/spec.md`
**Input**: Feature specification from `specs/217-sitemap-index/spec.md` (issue #2667)
**Owner rulings**: OQ-1 – OQ-8 recorded 2026-12-17 (`spec.md` § *Owner rulings*, made on the owner's
behalf; breaking changes accepted now, while adoption is low), with the declared-registry (FR-081) and
central-filter (FR-028) requirements and the off-state warnings (FR-073, FR-074).
**Revised**: 2026-12-17, after the architecture review of PR #2696 (B1, B2, S1 – S14, N1 – N14). No
ruling reopened; `research.md` opens with an index of where each finding is answered. **Owner rulings
OQ-9 – OQ-12 and the restated OQ-7** (2026-12-17) accept the review's consequences, OQ-11 and OQ-12 on
condition of admin visibility (`research.md` R-21; FR-064 – FR-066).

## Summary

Make `seo` the single generator of every channel's sitemap and turn it into a **sitemap index** of
root-level files split by type (`products`, `categories`, `cms`, `blog`; `landing` reserved for spec
218) and chunked at 10 000 URLs (hard limits 50 000 / 50 MB). The pages are enumerated by the modules
that own them through a new **declared** contribution registry, `seoSitemapSourceRegistry` (`catalog`,
`cms`, `blog`), which is the only place types come from — no list of types or change events exists
anywhere, and each contributor reports its own changes through the source it registered. `seo` applies
crawler policy **centrally to every source and to the storefront's fixed pages** (inactive / closed /
`noindex` / unconfigured-origin channel, spec 213's public redirect filter, a hook for #2689,
de-duplication), renders, stores generations in Postgres and serves them without ever generating on
the request path. A BullMQ **tick** (the `search` index-sync shape: BullMQ is the clock, the state is in
the stores) drives work under a per-channel **Redis lease with a Postgres fencing token**: durable
rebuild requests, an **in-place, hash-gated refresh** for the 6-hour reconcile and filter-only changes,
a new generation only for an origin / language / prefix change or a repack, and **claimed** dirty marks
for entity changes. A build never drops the files of a switched-off contributor and fails rather than
drop the type of a switched-on one with no source. The storefront deletes `app/sitemap.ts` (the 5 000
cap) and proxies the backend's files — `404` for a channel that advertises none, `503` on a host
mismatch; `robots.txt` and `llms.txt` name each channel's index on its own host. Entries carry the
entity's real `lastmod` (a stated data source per type; never "now"), the page head's `hreflang`
alternates and, for products, the main image as an absolute public URL. Switching `seo` off withdraws
the sitemap, and its module description and documentation say so in English and Polish; switching
`cms` off no longer switches `seo` off. The six PRs land on an integration branch and reach `master`
together. Details: `research.md` R-1 – R-22.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2
**Primary Dependencies**: Fastify, MikroORM (PostgreSQL), Zod, ioredis, BullMQ (backend); Next.js 15
Route Handlers and `rewrites` (storefront); React 19 + admin-kit (admin). **No new dependency.**
**Storage**: PostgreSQL (`sitemap_channel_state`, `sitemap_file`; `sitemap_cache` dropped); Redis sorted
sets for pending and in-flight marks, a per-channel lease; BullMQ queue `seo.sitemap` (tick + wake)
**Testing**: Vitest (co-located module tests, `backend/test/{contract,integration,perf}/seo/`,
`storefront/test/seo/`), admin component tests
**Target Platform**: Linux server (API + worker roles), Next.js storefront
**Project Type**: web (backend modules + storefront + admin)
**Performance Goals**: SC-002 full build of 500 000 products × 3 languages ≤ 10 min, ≤ 256 MB of live
memory after a forced collection, ≤ 512 MB of process growth with the heap limited to 1 GB; SC-003 one-entity change visible ≤ 2 min p95; SC-004 index < 100 ms, 10 000-URL file < 500 ms
p95 at the backend; SC-009 a reconcile over unchanged data writes nothing
**Constraints**: never generate on a crawler request when a queue exists; atomic generation swap; no
lost rebuild request; no file over 50 000 URLs / 52 428 800 bytes; no URL an anonymous visitor cannot
open; no sitemap advertised on an unconfigured origin; one copy per channel at rest
**Scale/Scope**: 4 modules touched (`seo`, `catalog`, `cms`, `blog`), contracts, storefront, admin,
docs EN + PL; ≈ 150 – 250 MB on disk per 500 000 × 3 channel (`data-model.md` § *Size and retention*,
measured by T039)

## Constitution Check

*GATE: checked before Phase 0 and re-checked after Phase 1.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | Owners enumerate their own pages and report their own changes through a `seo`-owned declared contribution registry (`contributes-to`; `notify` travels inside the contribution, no new edge); `seo` stops reading catalogue/CMS internals for the sitemap; no cross-module imports; category source uses catalog-internal 214 functions from inside `catalog`; the bulk-import notification stays inside `catalog`. |
| II API-first | Pass | Zod schemas in `packages/contracts/src/seo-sitemap.ts` and `seo.ts` first (`contracts/`); additive; tiers stated (`research.md` R-20: contributor-supplied types gain only optional members; read enums carry the D-302 `@extensible` marker from their first release); the legacy route's meaning change is breaking by owner ruling OQ-2 and is announced as such in the changeset and the upgrade note. |
| III TDD (NN) | Pass | `tasks.md` puts a failing test before every implementation task, including one per review fix (T021, T032, T034, T017, T047, T052, …); every FR traces to a test (traceability table). |
| IV YAGNI / deps | Pass | No new dependency; no new setting; no nested index; no gzip-at-rest; per-language split rejected (OQ-1); the pages route renders four paths per request instead of storing them. |
| V / VI / VIII | Pass | TypeScript; names follow conventions (`sitemap_file`, `seoSitemapSourceRegistry`, `seo.sitemap`, `blog.content_changed.v1`); all artefacts English, docs EN + PL in every PR that edits docs. |
| VII SEO & performance | Pass | Removes the 5 000 cap; protocol limits enforced (incl. 2 048-char `loc`); schema-valid documents only (no empty index); accurate `lastmod`; head-consistent alternates; storefront routes stay server-rendered Route Handlers; crawler requests never wait for generation; caches cannot mix builds. |
| IX UI reuse | Pass | Existing card extended with admin-kit `Table`, `Collapsible`, `Badge`, `Alert`; no new primitive. |
| X Queue consumers | Pass | BullMQ through `ctx.worker`, on the `search` index-sync shape (`search/src/backend/services/search-index-sync.ts`, `workers/search-index-sync-worker.ts`): tick scheduler + throttled wake, `removeOnComplete` / `removeOnFail` with attempts and backoff, state in Postgres and Redis, a lease per channel. |
| XI Tenancy (NN) | Pass | Sitemaps are public per-channel data, `@GlobalEntity()` like `sitemap_cache`; no organisation path exists or is needed; anonymous audience only. **Worker scope policy** (issue #894): a tick reads what is due with no tenant context and enters `enterSystemScope` only when there is work, opened beside `new Worker` (`check:entry-scope`); an idle tick writes no `tenant.escape_hatch` row. |
| XII Channel scoping (NN) | Pass | Membership through `entityIdsInChannelSubquery` / `listCategoryStorefrontPaths` (sanctioned accessors), channel from the request scope. |
| XIII Command Bus (NN) | Pass | No domain write: generation is a derived cache (`command-coverage-ignore` with reason, as today); admin "rebuild" sets a request only. |
| XIV Extensibility | Pass | Declared registry: spec 218 contributes a type, with its own change reporting, without changing `seo`, the contracts, the storefront or the admin (FR-081; T007, T007a, T019a). |
| XV Untouched core | Pass | An overlay can contribute a source through the registry. |
| XVI Palette | Pass | Existing `open-seo` action, keywords extended. |
| XVII Toggleable (NN) | Pass | `seo` off ⇒ no sitemap anywhere (OQ-3), worker gated, `notify` inert; the activation control's description and the docs warn (FR-073, FR-074). Contributor off ⇒ its type withheld at serve time, **kept by every build** (FR-048), its subscribers gated; contributor on ⇒ only its type re-rendered (FR-071). `cms` off ⇒ `seo` stays on (binding edge relaxed to `degrades-without`, FR-075). `url_redirects` `degrades-without`. Nothing deleted on off. Off-state tests in every PR that adds a surface. |

**Post-design re-check** (after the owner rulings, and again after the review of PR #2696): Pass. No
violation to justify. The review added durable requests, a lease and a fencing token (no new
technology — `search` runs the same), one column per concern, and one public route; it relaxed one
manifest edge (`seo` → `cms`), which reduces what an operator's switch takes down.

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
├── seo-sitemap.ts                     # NEW: registry + source types, schemas (D-302 markers), renderSitemapIndex, name regexes
└── seo.ts                             # crawler files `sitemapUrl`; admin status schema extended
packages/modules/seo/
├── src/manifest.ts                    # errorCodes SITEMAP_NOT_BUILT; dependencies ['auth','catalog']; degrades-without cmsPageReadPort + url_redirects; description (OQ-3 warning); palette keywords
├── src/backend/index.ts               # registry, worker, subscriptions, services
├── src/backend/entities/              # sitemap-channel-state.entity.ts, sitemap-file.entity.ts (sitemap-cache removed)
├── src/backend/services/
│   ├── sitemap-source-registry.ts     # NEW: declared registry; binds each source's notify
│   ├── sitemap-renderer.ts            # NEW: urlset/index XML, limits
│   ├── sitemap-build.service.ts       # NEW: generation, in-place refresh, part render, central pipeline, B2 classification
│   ├── sitemap-work.ts                # NEW: requests, marks (pending / in-flight claim), lease + fencing, pass, recovery
│   ├── sitemap-serve.service.ts       # NEW: manifest, file (served + retired), pages, legacy index, admin status
│   ├── meta-tag-resolver.service.ts   # cmsPageReadPort resolved only while cms is present
│   └── sitemap-generator.service.ts, sitemap-staleness.ts   # REMOVED
├── src/backend/workers/sitemap-worker.ts   # NEW: queue, tick scheduler, wake, processor
├── src/backend/routes.ts              # public + admin routes
├── src/migrations/<timestamp>_seo_sitemap_index.ts   # scaffolded by migration:new
├── src/admin/pages/SeoPage.tsx        # card
├── i18n/{en,pl}.json (incl. `module.description`), docs/seo.md (+ Polish copy and pin)
packages/modules/catalog/src/backend/
├── services/sitemap-sources.ts        # NEW: products + categories sources (each with its change relay)
├── services/catalog-bulk-import.service.ts   # notify both sources when an import run commits
├── services/category-storefront-paths.ts   # spec 214 §4 (create if neither 213 nor 214 landed)
└── index.ts, ../manifest.ts           # boot contribution, own ctx.subscribe → notify, contributes-to
packages/modules/cms/src/backend/services/cms-sitemap-source.ts (+ index.ts, manifest.ts)
packages/modules/blog/src/backend/services/blog-sitemap-source.ts, blog-content-events.ts (+ index.ts, manifest.ts)
storefront/
├── app/sitemap.ts                     # REMOVED
├── app/sitemap.xml/route.ts           # NEW
├── app/seo-sitemaps/[file]/route.ts   # NEW
├── lib/seo/sitemap-routes.ts          # NEW home of SITEMAP_STATIC_ROUTES / SITEMAP_DYNAMIC_ROUTES
├── lib/seo/sitemap-proxy.ts           # NEW (origin check, identity encoding, 404/503 mapping)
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
| R-1 | Backend `seo` is the single generator; storefront proxies its files and passes the list of its fixed pages, which `seo` filters and renders; `app/sitemap.ts` deleted. |
| R-2 | Index at `/sitemap.xml`, files at the host root `/sitemap-<type>-<n>.xml`, 10 000 URLs target, 50 000 / 50 MB enforced, `loc` ≤ 2 048 chars, no per-language split, no changefreq/priority. |
| R-3 | Tick + throttled wake (`search` shape) fanning out per-channel jobs at `concurrency: 4` with one full pass per process (NF-4), durable request columns stamped by the database clock, per-channel Redis lease + Postgres token taken by compare-and-set and checked on **every** holder write (NF-1), crash recovery at every holder start, in-place refresh vs new generation, retired generation for 300 s, rate-limited FR-044, no-queue TTL, scope only with work. |
| R-4 | Id-keyset parts; marks in pending sorted sets claimed into in-flight before reading; hash-gated re-render; no product field filter; bulk import and home-page setting notify; trigger table names every event; stated bounds. |
| R-5 | Declared registry `seoSitemapSourceRegistry`; `catalog` (products, categories), `cms`, `blog` contribute; spec 218 adds `landing` with no edit here; `seo` → `cms` becomes `degrades-without`. |
| R-6 | Pipeline steps 1 – 6 (the only numbering): source → channel gate (inactive / closed / `noindex` or unreadable / fallback origin ⇒ `404`) → 213 public-redirect filter → #2689 hook → dedup (cross-type per pass) → render (2 048-char rule). |
| R-7 | `lastmod` = the entity's real modification time, a stated column per type; never "now"; blog has no scheduling and lists `published` **and** `active` posts. |
| R-8 | Alternates = the page head's set incl. `x-default`, restricted to listed versions; never across channels; all languages of an entity in one file (OQ-1). |
| R-9 | Products carry their main image only, absolute, only when publicly reachable (OQ-4). |
| R-10 | Crawler files gain `sitemapUrl` (`null` when not advertised, fallback origin included); `robots.txt`/`llms.txt` use it per channel host. |
| R-11 | Off-state; unknown ≠ missing: copy forward an off contributor's type, drop an absent one's, fail on a present one without a source; `cms` off keeps `seo` on. |
| R-12 | Streaming per part, keyset queries; bench gates SC-002 – SC-004 and SC-009. |
| R-13 | Known addresses keep answering (index at same URL, `404` when not advertised); configured-origin precondition; `sitemap_cache` dropped; legacy route answers the index (OQ-2, Breaking); `sitemapOptions` shape in the changeset. |
| R-14 | Admin card: state, advertised reason, files incl. withheld, duplicate-host warning, async rebuild; no new permission. |
| R-15 | Storefront Route Handlers + `beforeFiles` rewrite; `none` ⇒ `404`; origin check ⇒ `503`; files `no-cache` + ETag; identity from the backend, Next compresses. |
| R-16 | No new check; indexability check repointed. |
| R-17 | No new dependency, no new setting. |
| R-18 | 213 T060/T062 (storefront filter in `app/sitemap.ts`) are carried by the central filter if landed, dropped if not; 213's files not edited here. |
| R-19 | Integration branch `integration/217-sitemap-index`; PR order; EN + PL docs in every PR; adoption list for scaffolded storefronts. |
| R-20 | Contract tiers: contributor-supplied types gain only optional members; read enums `@extensible`; `check:port-shape`, `check:release-intent`. |
| R-21 | Owner rulings OQ-9 – OQ-12 (host-check record in its own table, not fenced build state; the failure record written under the token): the backend detects a host mismatch on the manifest request (`x-sitemap-request-host`), records it on the channel's state and logs it; unconfigured origin and failed rebuilds are shown per channel with their fix and the served age, and logged as named events; designer review of the card's states. |
| R-22 | Search pages never listed (OQ-13): `/search` leaves `SITEMAP_STATIC_ROUTES` and `llms.txt`, the search page declares `noindex, follow` without canonical in every state (so `check:storefront-indexability` agrees), and the pipeline drops any path with `?` or `#`. The search robots is route-declared, not settings-driven (owner confirmation 2026-12-17); 218 PR-9's setting covers only the `/c/<slug>` and `/catalog` filter threshold. |

## Consistency with sibling features

- **`specs/213-url-redirects/`**: FR-024 = 213 FR-038 with ruling R2 (public rules only; lazy-rule
  sources over live pages stay listed), applied **centrally to every source and to the storefront's
  fixed pages** (FR-028); same `redirectSources` port and `degrades-without` edge; 213's
  `rules.changed.v1` / `map.compiled.v1` request an in-place refresh (213 FR-039). **Parity T059 holds
  by construction**: the storefront no longer filters on its own. 213's T060/T062 adapt
  `storefront/app/sitemap.ts`, which this feature's PR-4 deletes: if they have landed when PR-4 is
  implemented, their behaviour is carried by the central filter and the file is deleted; if they have
  not, they are dropped (research R-18, task T055a). 213 T061 targets this feature's pipeline step if
  217 PR-1 lands first (tasks T019). `PROTECTED_PATHS` gains the file pattern. This feature edits none
  of 213's files, and follows 213's release gating (`integration/213-url-redirects`, 213 T000) with its
  own integration branch.
- **214 (category URL keys)**: effective `/c/<key>` per channel × language through
  `listCategoryStorefrontPaths`; alternates per language with `x-default`; legacy spellings never
  listed (214 OQ-5 (4) test extended to the new files); membership filter kept, now intersected with
  reachability (ruling OQ-6), coherent with #2680 either way; 214 T028's edits to
  `sitemap-generator.service.ts` move to the catalog category source (tasks T014).
- **215 (reviews)**: no review URLs (`?reviewsPage=N` on the PDP, product canonical); reviews do not move
  `lastmod`. 215's T032 is the model for this feature's verification tasks.
- **216 (SEO import/export)**: no sitemap effect, as 216 R-12 states; SEO overrides do not move `lastmod`;
  #2689's per-page `noindex` slots into the pipeline's indexability step (FR-026).
- **218 (landing pages, #2668)** — also its ruling OQ-2, from whose scope this feature's ruling OQ-13 keeps every search page out of the sitemap
  (`research.md` R-22; its PR-9 setting covers only the `/c/<slug>` and `/catalog` filter threshold —
  search noindex is route-declared here, in PR-4): contributes a `landing` source to the declared registry and reports
  its own changes through the source's `notify`; no edit to `seo`, the contracts, the storefront or the
  admin (FR-080, FR-081). A Polish/English label for `landing` on the admin card is optional copy
  (FR-082).

## Delivery (phases → PRs; details in tasks.md)

All six PRs target the integration branch **`integration/217-sitemap-index`** (task T000, created from
`origin/master`, as `specs/213-url-redirects/` does with `integration/213-url-redirects`). Each is
reviewed on its own; only the complete series reaches `master`, in one merge request opened after
PR-6 and after `backend-suite.yml` has run on the integration branch by `workflow_dispatch` (D-198).
No release can therefore contain PR-1's removal of `seo`'s staleness subscriptions without PR-2's
replacement, or PR-4's removal of `/blog` from the static routes without PR-3's blog source (review
S9).

| PR | Ships | Merges into the integration branch after |
| --- | --- | --- |
| PR-1 | contracts, `seo` registry + tables + migration + renderer + generation + in-place refresh + work loop (tick, lease, requests, recovery) + public/legacy/pages routes, `catalog` and `cms` sources, crawler-files `sitemapUrl`, `seo` → `cms` edge relaxed; old generator removed | — |
| PR-2 | dirty marks with claim set, part re-render, contributor change reports, channel-wide triggers, 500k bench | PR-1 |
| PR-3 | `blog` source and `blog.content_changed.v1` | PR-1 |
| PR-4 | storefront: routes, rewrite, origin check, pages via the backend, robots/llms, removal of `app/sitemap.ts`, indexability check, OQ-3 description | PR-1 **and PR-3** |
| PR-5 | admin card incl. the problem states with their fixes (OQ-11, OQ-12), designer review, i18n, palette keywords | PR-1 |
| PR-6 | docs completed EN + PL, upgrade note with adoption section, final verification, the merge request to `master` | all |

Every PR that edits a module's `docs/` carries the Polish page and its translation-cache pin in the
same PR (`specs/conventions/module-documentation.md`; review S11). Every PR carries its changeset.

## Complexity Tracking

No constitution violation; **no new runtime dependency** (the default answer holds). Nothing to justify.

## Follow-ups (not in scope)

- #2689 per-page `noindex` implements the indexability step.
- #2680 category visibility alignment — no sitemap change needed either way.
- `llms.txt` page lists through the same source registry (spec 213 R-11 noted the same filter gap).
- The SEO screen's entity-type select feeds `cms_page` ids from a `CategorySelect` — a defect already on
  `master` (re-review NF-3), for its own issue.

## Handoff summary (for `endora-commerce-dev`)

Start with T000 (integration branch), then PR-1 in task order. The three things most likely to be got
wrong, each held by a named test: (1) never add a BullMQ job with a fixed id that outlives its run, never take a mark out of Redis
before its part is written, and put the token check on **every** holder write, not only the flip
(T017b, T021, T032, T034); (2) a build classifies
each type by its contributor's presence — copy forward, drop, or fail — never "absent from the
registry ⇒ delete" (T017, T047); (3) "no sitemap advertised" is `404` at both addresses, never an empty
index (T023, T052). Docs edits ship EN + PL in the same PR.
