# Research: Sitemap index per sales channel, split by type

Feature: `specs/217-sitemap-index/` · Issue #2667 · Measured against `origin/master` `38f7e4541a`.

Every decision is written as **Decision → Rationale → Alternatives rejected**. Rulings OQ-1 – OQ-8
are the owner rulings recorded on 2026-12-17 (`spec.md` § *Owner rulings*, made on the owner's behalf;
the owner asked for breaking changes now, while adoption is low). OQ-1 – OQ-5, OQ-7 and OQ-8 confirm
the recommendations; OQ-6 rules the intersection; OQ-3, OQ-4 and OQ-5 add obligations folded in
below (R-7, R-9, R-11). The same rulings tightened R-4 – R-6 (declared registry, central filters) and
settled the overlap with `specs/213-url-redirects/` (R-18).

## What exists (read before deciding)

| Fact | Where |
| --- | --- |
| Backend sitemap: one document per channel, one `sitemap_cache` row keyed by channel code, stale after 6 h, regenerated **inline on the request** that finds it stale | `packages/modules/seo/src/backend/services/sitemap-generator.service.ts`, `entities/sitemap-cache.entity.ts` |
| It walks every member id through `listEntityIdsForChannel` (offset pages of 500), then `findByIds` over the whole set — O(n) memory, O(n²/500) bridge reads | same file, `allMemberIds` |
| Products: availability through `catalogProductAvailabilityPort.describeChannelAvailability` (live languages, window, anonymous audience), keys through `catalogProductUrlKeyReadPort.effectiveKeys`, path through `productPath` | same file; `packages/contracts/src/product-scopes.ts:411`, `product-url-keys.ts:73` |
| Categories: membership + `isActive` only (no ancestor check), `/c/<slug>` in every channel language | same file |
| CMS pages: membership + published + active, listed at `/<localized slug>` — **not** the full path (R19D) and the home page is not dropped | same file; contrast `storefront/app/sitemap.ts` `cmsPageEntries` |
| Staleness: `product.updated.v1` with a field in `SITEMAP_PRODUCT_FIELDS`, `product.archived.v1` → `markAllStale()` (every channel) | `seo/src/backend/index.ts`, `services/sitemap-staleness.ts` |
| Public route `GET /api/v1/catalog/sitemap.xml`, channel from the request scope; admin list / regenerate / status / xml routes gated `catalog:write` | `seo/src/backend/routes.ts:225-345` |
| Storefront `app/sitemap.ts`: Next metadata route, `force-dynamic`, `PRODUCT_URL_LIMIT = 5000`, categories from the tree on every channel (no membership), blog = top-level categories + latest posts, `lastModified: now` except CMS | `storefront/app/sitemap.ts` |
| `SITEMAP_STATIC_ROUTES` / `SITEMAP_DYNAMIC_ROUTES` in that file are the second author of `check:storefront-indexability`; `llms-txt-base.ts` imports the static list | `backend/scripts/check-storefront-indexability.ts`, `storefront/lib/seo/llms-txt-base.ts` |
| `robots.txt` `Sitemap:` line = `absoluteUrl('/sitemap.xml')` — **the deployment's one origin** (`NEXT_PUBLIC_SITE_URL`), not the channel's | `storefront/lib/seo/robots-system-rules.ts:65` |
| Backend URL stamping = `StorefrontAddressService`: setting `sales_channels.storefront_url` per channel → `STOREFRONT_BASE_URL` → fallback | `seo/src/backend/services/storefront-address.service.ts` |
| Channel per host: `SALES_CHANNEL_HOST_MAP` (backend), a proxy-stamped `x-sales-channel` (storefront middleware) | `packages/platform/src/kernel/sales-channels/sales-channel-resolver.service.ts`; `storefront/middleware.ts` |
| Bridge keyset seam: `entityIdsInChannelSubquery(channelId, type)` lets an owner scope its own keyset query | `packages/platform/src/kernel/ports/sales-channel.ts` |
| Change events available: `product.{created,updated,archived,deleted}.v1`, `category.{created,updated,deleted}.v1`, `cms.content_changed.v1` (`kind: 'page'`, slugs), `sales_channels.membership_changed`, `sales_channels.identity_changed`, `sales_channels.lifecycle_changed`, `settings.value_changed`, `module.activation.changed`; **blog emits none** | grep of `packages/modules/{catalog,cms,blog}` and `packages/platform/src` |
| Queue pattern: Job Scheduler + kick on one queue, consumed through `ctx.worker`, built only when `processRunsWorkers` and `moduleQueueRedis` | `packages/modules/quote_requests/src/backend/workers/rfq-notification-delivery-worker.ts`, `quote_requests/src/backend/index.ts:960-1005` |
| Spec 213 (merged spec, implementation not started on `integration/213-url-redirects`): `urlRedirectMapPort.redirectSources(channelId, items)` → booleans over **public** rules; `seo` `degrades-without`; storefront sitemap filters by the public map; T059 parity | `specs/213-url-redirects/research.md` R-11, `contracts/events-and-ports.md` §2, §5 |
| Spec 214 (branch `feat/214-category-url-keys`): `categoryStorefrontPaths` / `listCategoryStorefrontPaths` in `catalog/src/backend/services/category-storefront-paths.ts`, reachable = live + active + every ancestor active; seo keeps its membership filter (T028); `category.url_keys.updated.v1` | `specs/214-category-url-keys/contracts/ports-and-events.md` §1, §4 |
| Spec 215: review pages are `?reviewsPage=N` on the PDP with the product canonical — no separate URL | `specs/215-product-reviews/research.md` R-12 (d) |
| Spec 216: SEO sheet has "no sitemap and no search effect"; per-page robots is #2689 | `specs/216-seo-metadata-import-export/research.md` R-12, spec OQ-3 |

## R-1 — One source of truth: the backend generates, the storefront serves

**Decision**: `seo` (backend) generates every entity URL of every channel. The storefront's
`/sitemap.xml` and its child-file addresses are thin Route Handlers that proxy the backend's stored
files byte for byte. The storefront renders exactly one file itself, `sitemap-pages.xml`, from its
hand-written `SITEMAP_STATIC_ROUTES` (its own route table: `/`, `/catalog`, `/search`, `/kontakt`),
and inserts it into the index it renders from the backend's file list. `storefront/app/sitemap.ts`
is deleted; its two route arrays move to `storefront/lib/seo/sitemap-routes.ts`.

**Rationale**: the backend already has the cache, the channel scoping, the availability projection
and the per-language keys; the storefront walks the catalogue through paginated public listings that
apply membership after cutting the page (the cause of its bounded-walk comments) and cannot see the
redirect rules' public/lazy split without the map download spec 213 had to design around. Only the
owner modules know visibility exactly. The storefront's fixed pages are the one thing the backend
cannot know — they are the storefront's route table, and `check:storefront-indexability` needs that
list hand-written on the storefront side as its second author. Proxying makes 213's T059 parity
(SC-006) hold by construction instead of by two filters.

**Alternatives rejected**:
- *Storefront generates (Next `generateSitemaps`)*: Next 15 emits `/sitemap/<id>.xml` files but **no
  index**, needs the ids before it can serve one, and would keep a second walker of the catalogue
  through listing endpoints that are not built for it. The 5 000 cap exists precisely because that
  walk is expensive.
- *Two implementations with defined roles* (backend for API clients, storefront for crawlers): the
  status quo the issue asks to remove; every rule (213 redirects, 214 keys, 2689 noindex) would be
  implemented twice.
- *Backend renders the storefront pages too*: it does not know the storefront's routes; a custom
  storefront has different ones.

## R-2 — Index layout, file names and limits

**Decision**:
- Index at `/sitemap.xml`; files at the **host root**: `/sitemap-<type>-<part>.xml`, `<type>` matching
  `^[a-z][a-z0-9]{1,23}$`, `<part>` 1-based. Types now: `products`, `categories`, `cms`, `blog`; the
  storefront's `pages` (no part: `/sitemap-pages.xml`); reserved for spec 218: `landing`.
- Target **10 000 `<url>` elements per file**; hard ceilings 50 000 URLs and 52 428 800 bytes enforced
  by the renderer (a file over either is never stored).
- No per-language split (ruling OQ-1). An entity's entries stay in one file.
- An empty type is absent from the index. No nested index (50 000 files × 10 000 URLs is far past any
  catalogue).
- `<changefreq>` and `<priority>` dropped (ruling OQ-5).

**Rationale**: sitemaps.org restricts the URLs a file may list to its own directory and below;
root-level files avoid relying on cross-submission rules. 10 000 URLs keeps one file ≈ 6 MB with
alternates and an image (≈ 600 B/entry), cheap to re-render incrementally (R-4), and far below both
ceilings. The type in the name is what Search Console groups by.

**Alternatives rejected**: `/sitemaps/<type>/<n>.xml` (Next's directory convention — directory
scope); 50 000 per file (incremental re-render of one product costs 5× more, and alternates push a
file toward the byte ceiling); per-language files (OQ-1).

## R-3 — Generation: pre-built by a BullMQ worker, stored in Postgres, served stale-while-building

**Decision**:
- A `seo-sitemap` queue with three job kinds, consumed through `ctx.worker`:
  `build-channel` (full build, job id `build:<channelId>` — BullMQ de-duplicates), `render-dirty`
  (incremental, job id `dirty:<channelId>`, 30 s delay so bursts coalesce), and a Job Scheduler
  `reconcile` every 6 h that enqueues `build-channel` for every active channel (FR-043). Pattern:
  `quote_requests`' `rfq-notification-delivery-worker.ts` (scheduler + kick on one queue).
- A full build writes the files of a **new generation**, then flips `sitemap_channel_state.
  served_generation` in one statement and deletes the previous generation's rows (FR-045). Readers
  only ever read the served generation.
- One build per channel at a time: a Postgres advisory lock keyed on the channel id, taken by the
  build and the incremental render.
- Serving reads only stored rows: the index from `sitemap_file` metadata, a file's payload by
  `(channel, served generation, type, part)`. Never generates (FR-040), except below.
- **No queue in the composition** (`moduleQueueRedis` undefined — the test harness, a single-process
  dev setup): the request that finds no served generation builds inline, as today; with a queue it
  enqueues `build-channel` and answers "pending" (FR-044).
- Boot (worker role only): ensure the scheduler and enqueue a build for every active channel with no
  served generation.
- Storage: payload as `text`; Postgres TOAST compresses it at rest.
- Generation is a derived cache: no Command, no audit entry (`command-coverage-ignore` with the same
  reason the current `regenerateForChannel` gives). The admin "rebuild" only enqueues.

**Rationale**: at 500 000 products an inline build is minutes long (SC-002) — longer than any crawler
or proxy waits — so generation must be off the request path. BullMQ is Principle X's mechanism and
`ctx.worker` gives the off-state gate for free. Generations give atomic swaps without one
multi-hundred-megabyte transaction.

**Alternatives rejected**:
- *On-demand with cache* (today): inline rebuild on the request that finds it stale; fails at scale.
- *Object storage / the assets library*: a new dependency edge and a second store for data that is
  small per file and already per channel.
- *gzip at rest (`bytea`) and `Content-Encoding` passthrough*: TOAST already compresses; the proxy
  layers compress on the wire; passthrough of encodings through the storefront proxy is a source of
  double-encoding bugs.
- *Redis as the store*: 900 MB of text at 1.5 M URLs is not cache-sized and must survive a flush.

## R-4 — Incremental invalidation

**Decision**:
- Files of entity types are chunked by **entity id** order (keyset). Each stored file records its
  lower bound key (`first_key`, inclusive; part 1 has the empty string); the next part's lower bound
  is its upper bound.
- A change marks **dirty** in Redis: `SADD seo:sitemap:dirty:<channelId>:<type> <entityId>`, or the
  member `*` for the whole type; `SADD seo:sitemap:dirty-channels <channelId>`, then enqueue
  `render-dirty`. The job drains with `SPOP` in batches, maps each id to the part whose bounds contain
  it, and re-renders only those parts (`*` → every part of the type). This is spec 213 R-8's
  set-then-drain shape: an event arriving while a job runs adds ids rather than being dropped.
- Re-rendering a part re-lists its key range from the source, applies the filters (R-6), renders,
  and compares the content hash: unchanged ⇒ no write, `content_changed_at` kept (FR-014 stays
  honest).
- A part that grows past 2× the target, or a type whose parts fall below a quarter of the target on
  average, enqueues `build-channel` (re-pack) instead of splitting in place.
- Channel-wide changes (FR-042) enqueue `build-channel` directly.
- Events → marks, **reported by the contributor** through the source it registered (R-5): each
  source is built around `createSitemapChangeRelay()`; the registry calls `source.connect(notify)` once
  when it accepts the source; the contributor's own `ctx.subscribe` handlers — registered statically in
  its own composition, on the events it already observes — call `notify({ salesChannelIds, entityIds })`
  after a change. `null` channel ids = every channel; `null` entity ids = the whole type. `seo`'s
  `notify` is a no-op while `seo` is not effectively present, never throws into the contributor's
  subscriber, and otherwise writes the marks below. No list of event names exists anywhere (FR-081).
- Channel-wide events handled by seo itself (these are crawler-policy inputs `seo` owns, not sources):
  `sales_channels.identity_changed`, `sales_channels.lifecycle_changed`, `settings.value_changed` for
  `sales_channels.storefront_url` and `seo.default_robots`, `module.activation.changed` for
  `url_redirects` or for any module that **has registered a source** (the set is derived from the
  registry at the time of the event, never written down), and 213's `url_redirects.rules.changed.v1` /
  `url_redirects.map.compiled.v1`.
- Redis is not durable and the in-process EventBus is not either; the 6-hour reconcile is the bound.

**Rationale**: a large shop's ERP sync emits `product.updated.v1` continuously; re-rendering a
10 000-URL part costs seconds, a full build minutes. The owner knows which of its writes change its
pages (the product source already owns the field filter that used to be `seo`'s
`SITEMAP_PRODUCT_FIELDS`). Subscriptions stay static and inside each module's own seam, so
`check:subscribe-seam` holds without a ledger entry; the contributor's subscriber is gated on the
contributor's presence, which is the right gate (an absent contributor's type is withheld anyway). A
new type — spec 218's `landing` — brings its own subscriptions with its source and edits nothing in
`seo` or the contracts.

**Alternatives rejected**:
- *`markAllStale()` on every change* (today): every product edit invalidates every channel.
- *A published constant of change events that `seo` subscribes to statically, plus a `dirtyFrom`
  member per source* (this feature's first draft): a hand-kept list — spec 218 would have to edit this
  feature's contract to be kept fresh, which the owner's rulings forbid (FR-081).
- *Dynamic subscription by `seo` to the names the registered sources declare*: depends on boot-hook
  ordering between contributors and seo, and a subscription made outside the module's composition is
  what `check:subscribe-seam` exists to refuse.
- *Event names declared in the contributor's manifest and read by `seo` at composition*: the platform
  offers a module no read of other modules' manifests at registration; adding one is a kernel change
  for a problem the relay solves inside the contribution.
- *Contributors call a seo port on every write*: a cross-module call in every write path of three
  modules, each a `degrades-without` edge. The relay is called from after-commit subscribers, not from
  write paths, and needs no edge because it travels inside the contribution.
- *Chunk by `updatedAt`*: every edit moves an entity between files.

## R-5 — Sources are owned by the modules that own the pages: a declared registry, `seoSitemapSourceRegistry`

**Decision**: `seo` owns a contribution registry, `seoSitemapSourceRegistry` (container name, interface
`SitemapSource` in `packages/contracts/src/seo-sitemap.ts`). Contributors push one source per type
from a contribution-only boot hook and declare `nonBindingDependencies: [{ moduleId: 'seo', name:
'seoSitemapSourceRegistry', kind: 'contributes-to', … }]`. The registry enumerates only sources whose
contributing module is effectively present.

**The registry is the only declaration of what the sitemap holds** (owner ruling, 2026-12-17; FR-080,
FR-081). Checked against the first draft of `contracts/sitemap-sources.md`, the registry met the
requirement for *enumeration* but not for *freshness* and *presentation*: three hand-kept lists
remained, and each is removed —

| Hand-kept list in the first draft | Replaced by |
| --- | --- |
| `SITEMAP_SOURCE_CHANGE_EVENTS` in the contracts (spec 218 "appends") and `dirtyFrom` checked against it | the contributor reports its own changes through `connect(notify)` (R-4) |
| index order "products, categories, cms, blog, then others" | alphabetical by type code, then part |
| `image:` namespace "only in `products` files" | declared when an entry of the file carries an image |
| `module.activation.changed` "for a contributor" | the contributor set derived from the registry |

The admin card's `defineEnumLabels` map stays, as **copy** owned by the screen
(`specs/conventions/module-i18n.md`: "a screen showing another module's records still owns the
copy"); an unlabelled type is shown by its code (FR-082), so the map gates nothing. No build, serve,
filter or admin code path branches on a type code; T007a holds that structurally. Contributions:

| Contributor | Type | Built over |
| --- | --- | --- |
| `catalog` | `products` | one keyset query per page over live products `id > cursor` and `id in entityIdsInChannelSubquery(channel,'product')`; `describeChannelAvailability` (live languages, window, anonymous audience), `effectiveKeys`, `productPath`, main image |
| `catalog` | `categories` | `listCategoryStorefrontPaths` (spec 214 §4; reachable only) intersected with channel membership (ruling OQ-6) |
| `cms` | `cms` | published + active + member pages, per language the page has content in that the channel serves, path from `findStorefrontLinks`' path logic (full path, R19D); the page named by the `homepage_cms_page_slug` setting is omitted (`/` is in the storefront file) |
| `blog` | `blog` | blog index, categories and published posts of the channel, per language, under the channel's blog prefix (`blogPath`); only where the channel has blog routing (ruling OQ-8) |

`seo` keeps: the channel scope (origin, languages, prefixes), the channel-level gates (closed,
`noindex`), the redirect filter, the noindex hook, de-duplication, chunking, rendering, storage,
serving — all applied to every registered source alike (R-6, FR-028).

`catalog` (non-deactivatable) and `cms` stay in `seo`'s `dependencies` (the meta-tag resolver still
binds them); `blog` gains no edge in either direction except `contributes-to`.

**Rationale**: Principle I — the module that serves a page decides whether an anonymous visitor may
open it. The category source can call spec 214's catalog-internal functions directly, which `seo`
cannot. The registry gives FR-071 (a switched-off contributor's type disappears at once) and FR-080 /
FR-081 (spec 218 contributes `landing`, with its own change reporting, without a change in `seo`, the
contracts, the storefront or the admin). Spec 213's `urlAddressSourceRegistry` is the precedent for the
shape; it keeps a per-source `changeEvents` list that its owner subscribes to, which this feature does
not copy for the reason in R-4.

**Alternatives rejected**:
- *Keep every read in `seo` through ports* (today): `seo` re-implements reachability for each type
  (it already diverged — CMS paths, the home page, category ancestors), and blog would need a new
  read port into `seo`'s consumer list.
- *Reuse 213's `urlAddressSourceRegistry`*: owned by `url_redirects`, which is optional; `seo` would
  depend on it to list anything.

## R-6 — What qualifies (the filter pipeline), applied centrally to every source

**Decision**: a URL is listed iff all hold, applied in this order per rendered part. Step 1 is the
source's; **steps 2 – 5 are the pipeline's and run over every registered source's entries, with no
per-type branch** (owner ruling 2026-12-17, FR-028): a source never filters redirects, never consults
the channel's robots default and cannot opt out. Held by T019a with a fixture source that does
nothing about redirects.
1. **Source** — the owner's reachability for an anonymous visitor on the channel, now (FR-020 –
   FR-023; R-5 table). Products: exactly today's predicate (member, not archived/deleted, on in the
   language, inside the window, anonymous audience). Product visibility rules (spec 202) act through
   channel membership, so the member check covers the website rule.
2. **Channel gate** (seo): channel closed (`anonymousAccess = false`) or effective `seo.default_robots`
   starting `NOINDEX` ⇒ the index names no file (FR-025, ruling OQ-7). The files are not built.
3. **Redirect filter** (seo, spec 213 R-11): batches of candidates `(rawPath, languageCode,
   logicalPath)` to `urlRedirectMapPort.redirectSources`; `true` ⇒ omitted. Resolved per use only
   after `effectiveState.isPresent('url_redirects')`, never in a `catch` (`degrades-without`). Lazy
   rules are never considered (ruling R2).
4. **Indexability hook** (seo, FR-026): an internal `SitemapIndexability` step that answers "listed"
   for everything today; #2689 implements it over its per-page robots store, in batches. No contract
   change is needed then.
5. **Dedup** by `loc` within the channel build.

**Rationale**: owners decide reachability; seo decides crawler policy, which it already owns
(robots, `llms.txt`). The redirect filter stays one step of the pipeline as 213's plan asks ("keep the
redirect filter as a step of the rewrite").

**Alternatives rejected**: filtering by membership only for categories (lists inactive subtrees);
every category the storefront serves without membership (OQ-6 alternative); *the redirect filter
applied by each source* (213's storefront draft, T060/T062, filtered inside the one walker it had):
every new type would have to remember it, and a type that forgets lists redirected addresses — the
failure FR-028 exists to make impossible.

## R-7 — `lastmod` (ruling OQ-5: kept, and truthful)

**Decision**: entry `lastmod` = what the source returns as the entity's real modification time, from
columns the owners already record (no new column; verified on the entities named):

| Type | Data source |
| --- | --- |
| products | per language: max of `products.updated_at` (`Product.updatedAt`, `onUpdate`), the channel's `product_channel_scopes.updated_at`, the (channel, language) `product_channel_language_scopes.updated_at`, the effective `product_url_keys.updated_at` |
| categories | `categories.updated_at`; with spec 214, max with the category's URL-key rows unless 214 makes every key write a category write |
| cms | max of `cms_pages.updated_at` and `published_at` when ≤ now — the page has one time for every language (`translations` is JSON on the row) |
| blog posts | max of `blog_posts.updated_at` and `published_at` when ≤ now (a scheduled post appears at `published_at` without a write) |
| blog categories | `blog_categories.updated_at` |
| blog index | the newest `lastModified` among the posts it lists; none when it lists none |
| storefront pages | none |

The first draft's `publishedAt ?? updatedAt` for CMS was wrong: an edit after publication would have
kept the publication time. Never generation or request time; absent when unknown. A rebuild over
unchanged data moves no entry's time (held by T017 with a frozen clock). A write that changes a page
without moving any of these columns is a timestamp gap recorded in the PR and fixed in the owner,
never papered over with "now". SEO metadata overrides and reviews do **not** move it
(spec 216 R-12 "no sitemap effect"; spec 215 has no separate review URLs). File `lastmod` in the index
= `content_changed_at`, moved only when the rendered bytes change.

**Rationale**: search engines discard `lastmod` from sites where it is consistently inaccurate; the
current storefront stamps "now" on almost everything.

**Alternatives rejected**: file `lastmod` = max entry `lastmod` (misses removals); including SEO
override and review times (contradicts 216; reviews are not a page of their own); dropping `lastmod`
with `changefreq` and `priority` (OQ-5 considered it: engines use an accurate `lastmod`, unlike the
other two); stamping "now" where a time is missing (what today's storefront does, and why engines
learn to ignore a site's `lastmod`).

## R-8 — Language alternates

**Decision**: each `<url>` carries `xhtml:link rel="alternate" hreflang="<code>"` for every language
version **listed** for the same entity on the same channel, itself included, plus `x-default` exactly
where the page head declares one (pages whose logical path is the same in every language:
`pageAlternates` in `storefront/lib/i18n/locale-path.ts` sets `x-default` to the unprefixed path; the
product page's alternates come from the backend's paths). A source returns, per entity, its per-
language paths and its `xDefault` path or `null`; the renderer writes the alternates only when the
entity has ≥ 2 language entries. Never across channels, even when two channels sell the same entity
(they are different hosts and different offers; page heads do not cross channels either).

**Rationale**: SC-007 — Google requires sitemap and head alternates to agree; one path builder per
type serves both.

**Alternatives rejected**: cross-channel alternates (needs a channel-to-region model that does not
exist; out of scope); alternates only in page heads (works, but the issue asks for them).

## R-9 — Images (ruling OQ-4)

**Decision**: product entries carry one `<image:image><image:loc>` with the product's **main** image
(the image the product page uses for its social preview when no override is set), as an **absolute**
URL, and only when that image is **publicly reachable** — served from a public delivery address an
anonymous visitor can fetch, not a private or signed asset; otherwise none. No other gallery image and
no other built-in type carries images. Only `image:loc` (the other image tags are deprecated by
Google). The source produces the absolute URL with the same public-asset URL builder the product
page's social preview uses, so the two cannot disagree; the renderer drops (and logs) any image value
that is not an absolute `http(s)` URL rather than completing it.

**Alternatives rejected** (OQ-4): no images at all; every gallery image (costlier to read at 500 000
products, little added value); relative image paths (invalid in `image:loc`).

## R-10 — `robots.txt` and `llms.txt` per channel host

**Decision**: the crawler-files answer (`GET /api/v1/storefront/seo/crawler-files`,
`storefrontCrawlerFilesSchema`) gains an optional, additive `sitemapUrl: string | null` — the absolute
index address on the channel's resolved storefront origin (`StorefrontAddressService`), or `null` when
FR-025 applies. The storefront writes `Sitemap: <sitemapUrl>` when it is a string, none when `null`,
none when `seo` answers `MODULE_DISABLED` (FR-050, ruling OQ-3), and falls back to today's
`absoluteUrl('/sitemap.xml')` only when the member is **absent** (an older backend). `llms.txt` links
the same value. The admin preview uses the same answer, so it cannot disagree.

**Rationale**: `robots.txt` is per host; today's line is the deployment's single origin even when a
proxy serves several channels on several hosts. The backend already resolves the origin it stamps
every sitemap URL with; one resolution for both keeps the index and the line on the same host.

**Alternatives rejected**: deriving the origin from the request's `Host` / `X-Forwarded-Host` (trust
and proxy configuration problems; the stamped URLs would still come from the setting and could
disagree).

## R-11 — Off-state

**Decision**:
- `seo` off: its routes answer `503 MODULE_DISABLED` (the gate); the storefront maps that to `404`
  for `/sitemap.xml` and every file, omits the `Sitemap:` line, and the worker stops (`ctx.worker`).
  Rows are kept; switching on serves the served generation again and `module.activation.changed`
  enqueues a build (FR-070, ruling OQ-3).
- `cms` off: `seo` binds `cms` today, so `seo` is effectively off too — as before this feature.
- `blog` off: the registry stops enumerating its source; the index is assembled from present sources
  only, so the blog files vanish from the next index request; the next build deletes them (FR-071).
- `url_redirects` off: the filter step does nothing; `module.activation.changed` enqueues a build so
  formerly omitted addresses return within 2 minutes (FR-072; 213: "the sitemaps MUST be as before").
- `catalog` is non-deactivatable.

- **Warnings** (ruling OQ-3): switching `seo` off now removes the shop's sitemap-based
  discoverability, which it did not before. The module description the platform modules screen shows
  beside the switch (`SEO/src/manifest.ts` `description` and `module.description` in
  `SEO/i18n/{en,pl}.json`, rendered through `packages/platform/src/lifecycle/module-text.ts`) and the
  documentation's *When the module is switched off* section (`SEO/docs/seo.md` and its Polish copy),
  beside the existing "a channel set to `NOINDEX` becomes indexable again" warning, both say so
  (FR-073, FR-074).

**Alternatives rejected**: a storefront fallback sitemap while `seo` is off (OQ-3 alternative).

## R-12 — Performance at 500 000 products

**Decision**: a build streams per part — one keyset page of 1 000 entities at a time from the source,
rendered into the current part's buffer; at the target the part is written and released. Peak
memory ≈ one part's string (~6 MB) plus one page of records. Product source queries per page: keyset
product read with the membership subquery, `describeChannelAvailability`, `effectiveKeys`, main image —
4 statements per 1 000 products ⇒ ~2 000 statements for 500 000. Redirect filter: one
`redirectSources` call per part. Bench (`backend/test/perf/seo/sitemap-500k.test.ts`, modelled on
`backend/test/perf/product_feeds/generation-100k.test.ts`) gates SC-002 – SC-004 before PR-2 merges.

**Rationale**: removes today's O(n) id sets, `findByIds` over the whole channel and O(n²) offset
paging of the bridge.

## R-13 — Migration and compatibility

**Decision**:
- `https://<host>/sitemap.xml` keeps its address and becomes the index (valid at the same URL; search
  engines accept an index where a urlset was). No new address replaces an old one, so no redirect is
  needed. Resubmitting in Search Console is optional.
- `GET /api/v1/catalog/sitemap.xml` answers the backend index for the request's channel, without
  `sitemap-pages.xml` (ruling OQ-2, **breaking**; the owner asked for breaking changes now, while
  adoption is low); its children are absolute storefront URLs. A custom storefront that proxied it as
  a flat sitemap must also serve the files at its host root — by proxying the file route
  (`GET /api/v1/storefront/seo/sitemap/files/:name`) behind a root-level rewrite, or by rendering the
  index from `GET /api/v1/storefront/seo/sitemap` as the reference storefront does. The upgrade note is
  marked **Breaking** for custom storefronts, names this proxy case and gives the code for both
  (`contracts/storefront-sitemap-api.md` §3).
- `sitemap_cache` is dropped by a `seo` migration (derived data; the first build replaces it).
- Admin `POST …/regenerate` changes from synchronous to `202` + state; `GET …/xml` keeps answering the
  index and gains `?file=`. Admin routes are not a published contract for overlays, but the change is
  in the changeset.
- `@endora-commerce/contracts`: additive (`seo-sitemap.ts`, `sitemapUrl`); `sitemapStatusSchema` keeps
  its members and gains new ones.

## R-14 — Admin surface

**Decision**: the existing Sitemap card on the SEO screen (`seo/src/admin/pages/SeoPage.tsx`) gains a
state column, an expandable file table (admin-kit `Table`, `Collapsible`), per-file preview/download
and a duplicate-host warning (`Alert`). Routes stay under `requireAdmin('catalog:write')` — no new
permission code, so no permission-manifest change. The `open-seo` palette action gets the keywords
`sitemap index` (and Polish `indeks mapy witryny`). New strings in `seo/i18n/{en,pl}.json`. Polling
the state every 5 s while queued/building, stopped when the card unmounts.

**Alternatives rejected**: a separate sitemap screen (more navigation for one card); a new `seo:read`
permission (out of scope; would change what existing roles see).

## R-15 — Storefront serving

**Decision**:
- `storefront/app/sitemap.xml/route.ts` (replaces `app/sitemap.ts`, like `robots.txt` did): fetches
  `GET /api/v1/storefront/seo/sitemap` with the channel header; renders the index with the shared
  `renderSitemapIndex` from `@endora-commerce/contracts` adding `sitemap-pages.xml` first; `pending`
  ⇒ `503` `Retry-After: 120`; `MODULE_DISABLED` ⇒ `404`; backend unreachable ⇒ `503` `Retry-After: 300`;
  closed / noindex ⇒ `200` empty index.
- `storefront/next.config.js` `rewrites().beforeFiles`: `/:file(sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\\.xml)`
  → `/seo-sitemaps/:file`; `storefront/app/seo-sitemaps/[file]/route.ts` serves `sitemap-pages.xml`
  locally and streams any other name from the backend, forwarding `ETag` / `If-None-Match` and
  answering `304`.
- `storefront/middleware.ts` treats the file names as files (no language parsing, no redirect step);
  spec 213's `PROTECTED_PATHS` gains the pattern; `RESERVED_TOP_LEVEL_SEGMENTS` gains `sitemap.xml`
  and `seo-sitemaps` (both now directories under `app/`); `robots-directive.ts`' matcher excludes the
  files as it excludes `sitemap.xml`.
- `Cache-Control: public, max-age=3600` on files and `max-age=300` on the index.

**Rationale**: Route Handlers can answer `404`/`503` and stream bytes, which a `MetadataRoute.Sitemap`
cannot (the `robots.txt` precedent of spec 144). `beforeFiles` rewrites win over the CMS catch-all.

## R-16 — Checks

**Decision**: no new `check-*` script. `check:storefront-indexability` is pointed at
`storefront/lib/seo/sitemap-routes.ts`; `SITEMAP_STATIC_ROUTES` loses `/blog`, and
`SITEMAP_DYNAMIC_ROUTES` gains `/blog/[[...slug]]` (the blog source now lists the blog index under the
operator's prefix). Its test and, if the tree's file count moved it out of band, its read size follow
`specs/conventions/check-estate.md`. New public routes are added to
`backend/test/contract/http/unauthenticated-routes.ledger.ts`.

## R-17 — No new dependency

XML is rendered by string templates with the existing escaping (as today); BullMQ, ioredis and
MikroORM are in the stack. No setting is added: the part size is a constant, the image choice is
ruling OQ-4, and the freshness bounds are requirements.

## R-18 — The overlap with `specs/213-url-redirects/` tasks T060 / T062

**Fact**: 213's T060 (failing `SF/test/seo/sitemap-redirects.test.ts`) and T062 (implement the filter
in `SF/app/sitemap.ts`) adapt the storefront's own sitemap walker so it drops URLs matched by the
**public** redirect map. This feature's PR-4 deletes `storefront/app/sitemap.ts` (R-1), which voids
both tasks.

**Decision**: the behaviour those tasks protect — redirect sources excluded, public rules only, a lazy
rule's live source kept (213 ruling R2) — is carried by this feature's central filter (R-6 step 2,
FR-028), applied to every source, and SC-006 parity then holds by construction. When 217's PR-4 is
implemented (task T055a):
- **if 213's T060/T062 have landed**, their behaviour is already carried by the central filter (T019,
  T019a); `storefront/app/sitemap.ts` and `storefront/test/seo/sitemap-redirects.test.ts` are deleted
  with the rest of the walker, and each still-meaningful assertion of T060 (public rules only; lazy
  source kept; no map ⇒ nothing omitted) is checked to exist in T019 / T019a before the deletion;
- **if they have not landed**, they are dropped: 213's storefront filter is never written, and the
  PR description says so for 213's tracking.

This feature does not edit 213's files; recording the outcome in 213's `tasks.md` is 213's to do.

**Alternatives rejected**: implementing 213's T062 in the storefront first and deleting it in PR-4 (work
written to be thrown away); keeping a storefront filter as a second line of defence (two filters that
can disagree — exactly the parity defect SC-006 removes).
