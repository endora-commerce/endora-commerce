# Research: Sitemap index per sales channel, split by type

Feature: `specs/217-sitemap-index/` · Issue #2667 · Measured against `origin/master` `38f7e4541a`;
revised against `aa7ed0bce7` after the architecture review of PR #2696 (2026-12-17).

Every decision is written as **Decision → Rationale → Alternatives rejected**. Rulings OQ-1 – OQ-8
are the owner rulings recorded on 2026-12-17 (`spec.md` § *Owner rulings*, made on the owner's behalf;
the owner asked for breaking changes now, while adoption is low). OQ-1 – OQ-5, OQ-7 and OQ-8 confirm
the recommendations; OQ-6 rules the intersection; OQ-3, OQ-4 and OQ-5 add obligations folded in
below (R-7, R-9, R-11). The same rulings tightened R-4 – R-6 (declared registry, central filters) and
settled the overlap with `specs/213-url-redirects/` (R-18). **The review of PR #2696 reopened no
ruling**; it changed how the design carries them (index below).

## Review of PR #2696 — where each finding is answered

| Finding | Answered in |
| --- | --- |
| B1 fixed job ids, `SPOP` drain | R-3 (tick + wake, durable requests, lease, fencing), R-4 (claim set) |
| B2 unknown ≠ missing | R-11 *What a build does with a type it cannot rebuild*; `contracts/sitemap-sources.md` §1 |
| S1 empty index is invalid | R-6 step 2, R-13, R-15 (`404` at both addresses) |
| S2 fallback origin | R-6 step 2, R-10, R-15 (origin check), R-19 (upgrade precondition) |
| S3 pages file outside the filter | R-1, R-6, R-15 (`…/sitemap/pages`) |
| S4 freshness bounds | R-4 (bounds table, no field filter, bulk import, home page setting) |
| S5 locks and crash recovery | R-3 |
| S6 storage churn | R-3 (in-place refresh), `data-model.md` § *Size and retention* |
| S7 cache lifetimes | R-15, R-3 (retired generation) |
| S8 `cms` off | R-11, R-5 |
| S9 release gating | R-19 |
| S10 contributor on/off | R-4 trigger table, R-11 |
| S11 docs fragments | R-19 |
| S12 scaffolded storefronts | R-19 |
| S13 contract tiers | R-20 |
| S14 verification | `tasks.md` T031, T042, T049, T060, T066, T072 |
| Owner rulings OQ-9 – OQ-12, OQ-7 restated | R-21 |
| Re-review NF-1 fence on every write | R-3 *Fencing* and *Recovery*; `data-model.md` § *Fencing* |
| Re-review NF-2 atomic dirty-set exit, in-flight per holder | R-4 *Drain* |
| Re-review NF-3 every `cms_page` path gated | R-11 *`cms` off* |
| Re-review NF-4 one long build blocks no other channel | R-3 *Scheduling* |
| Re-review nits | pages `404` R-15; off rows on a scope change R-11; D-302 alias R-20; database clock R-3; OQ-7 headline `spec.md` |
| N1 – N14 | N1 R-6; N2 R-2, R-6; N3 spec SC-007; N4 R-6 step 5; N5 R-7; N6 R-4; N7 R-3; N8 R-3, plan XI; N9 R-6 / §2a / R-18 numbering; N10 `contracts/admin-api.md` §2; N11 spec; N12 T057a; N13 T002; N14 R-15 |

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
| `robots.txt` `Sitemap:` line = `absoluteUrl('/sitemap.xml')` — **the deployment's one origin** (`NEXT_PUBLIC_SITE_URL`, else `STOREFRONT_URL`, else `http://localhost:3000`), not the channel's | `storefront/lib/seo/robots-system-rules.ts:65`, `storefront/lib/seo/site-url.ts` |
| Backend URL stamping = `StorefrontAddressService`: setting `sales_channels.storefront_url` per channel → `STOREFRONT_BASE_URL` → `fallback` = `http://localhost:3000`, and the answer names its rung | `seo/src/backend/services/storefront-address.service.ts:26` |
| Unreadable crawler policy is treated as `noindex, nofollow` | `seo/src/backend/services/crawler-files.service.ts` `POLICY_WHEN_UNREADABLE` |
| Channel per host: `SALES_CHANNEL_HOST_MAP` (backend), a proxy-stamped `x-sales-channel` (storefront middleware) | `packages/platform/src/kernel/sales-channels/sales-channel-resolver.service.ts`; `storefront/middleware.ts` |
| Bridge keyset seam: `entityIdsInChannelSubquery(channelId, type)` lets an owner scope its own keyset query | `packages/platform/src/kernel/ports/sales-channel.ts` |
| Change events available: `product.{created,updated,archived,deleted}.v1`, `category.{created,updated,deleted}.v1`, `cms.content_changed.v1` (`kind: 'page'`, slugs), `sales_channels.membership_changed`, `sales_channels.identity_changed` `{ channelCode }` (create, update — languages, prefixes, anonymous access), `sales_channels.lifecycle_changed` `{ channelCode, invalidateAll }` (activate, deactivate, delete, default), `settings.value_changed` `{ settingCode, salesChannelIds, globalValueUpdated }`, `module.activation.changed`; **blog emits none** | `packages/modules/sales_channels/src/backend/services/sales-channels.service.ts:612-636`; `packages/contracts/src/settings.ts` `SettingsValueChangedPayload`; grep of `packages/modules/{catalog,cms,blog}` |
| Publication windows reach subscribers only through the catalogue's sweep: one `product.updated.v1` `['publicationWindow']` per crossing, every 5 minutes | `catalog/src/backend/services/publication-window-sweep.ts:42` |
| A main-image change is `product.updated.v1` `['media']` | `catalog/src/backend/services/gallery.service.ts:417` |
| The CSV bulk import emits no product event for the rows it writes (only `['scopedStatus']` for scoped imports) | `catalog/src/backend/services/catalog-bulk-import.service.ts` |
| Blog storefront predicate: `deleted_at is null`, `active = true`, `status = 'published'`, channel assignment, post in language; **no scheduling** | `blog/src/backend/services/blog-storefront-resolver.ts:317` |
| Queued work with marks, an in-flight claim set and a lease; BullMQ as the clock only (tick scheduler + throttled, deduplicated wake, `removeOnComplete` / `removeOnFail`) | `packages/modules/search/src/backend/services/search-index-sync.ts`, `search/src/backend/workers/search-index-sync-worker.ts` (the command outbox drain's shape, `platform/src/commands/outbox/{drain-worker,wake}.ts`) |
| An idle tick enters no scope (issue #894) | `catalog/src/backend/services/publication-window-sweep.ts`, search's worker |
| Presence has two axes: `effectiveState.presence(id)` answers `platformAvailable` and `operatorActivated`; `isPresent` is their conjunction | `packages/platform/src/kernel/lifecycle/effective-state.ts` |
| Spec 213 (merged spec, implementation on `integration/213-url-redirects`): `urlRedirectMapPort.redirectSources(channelId, items)` → booleans over **public** rules; `seo` `degrades-without`; storefront sitemap filters by the public map; T059 parity; an integration branch gates its PRs into one release (213 `tasks.md` T000) | `specs/213-url-redirects/research.md` R-11, `contracts/events-and-ports.md` §2, §5 |
| Spec 214 (branch `feat/214-category-url-keys`): `categoryStorefrontPaths` / `listCategoryStorefrontPaths` in `catalog/src/backend/services/category-storefront-paths.ts`, reachable = live + active + every ancestor active; seo keeps its membership filter (T028); `category.url_keys.updated.v1` | `specs/214-category-url-keys/contracts/ports-and-events.md` §1, §4 |
| Spec 215: review pages are `?reviewsPage=N` on the PDP with the product canonical — no separate URL | `specs/215-product-reviews/research.md` R-12 (d) |
| Spec 216: SEO sheet has "no sitemap and no search effect"; per-page robots is #2689 | `specs/216-seo-metadata-import-export/research.md` R-12, spec OQ-3 |
| Reference storefront is copied into client instances; a copy does not follow later releases (D-195) | `specs/conventions/check-inventory.md` (`check:storefront-indexability` row) |

## R-1 — One source of truth: the backend generates, the storefront serves

**Decision**: `seo` (backend) generates every entity URL of every channel. The storefront's
`/sitemap.xml` and its child-file addresses are thin Route Handlers that proxy the backend's stored
files byte for byte. The storefront **names** its own fixed pages — its hand-written
`SITEMAP_STATIC_ROUTES` (its route table: `/`, `/catalog`, `/kontakt` — **not `/search`**, R-22) — and the backend
**filters and renders** them as `sitemap-pages.xml` through the same central pipeline as every other
type (review S3; R-6, R-15). `storefront/app/sitemap.ts` is deleted; its two route arrays move to
`storefront/lib/seo/sitemap-routes.ts`.

**Rationale**: the backend already has the cache, the channel scoping, the availability projection
and the per-language keys; the storefront walks the catalogue through paginated public listings that
apply membership after cutting the page (the cause of its bounded-walk comments) and cannot see the
redirect rules' public/lazy split without the map download spec 213 had to design around. Only the
owner modules know visibility exactly. The storefront's fixed pages are the one thing the backend
cannot know — they are the storefront's route table, and `check:storefront-indexability` needs that
list hand-written on the storefront side as its second author — so the storefront passes the list and
the backend applies FR-028 to it. Proxying makes 213's T059 parity (SC-006) hold by construction
instead of by two filters.

**Alternatives rejected**:
- *Storefront generates (Next `generateSitemaps`)*: Next 15 emits `/sitemap/<id>.xml` files but **no
  index**, needs the ids before it can serve one, and would keep a second walker of the catalogue
  through listing endpoints that are not built for it. The 5 000 cap exists precisely because that
  walk is expensive.
- *Two implementations with defined roles* (backend for API clients, storefront for crawlers): the
  status quo the issue asks to remove; every rule (213 redirects, 214 keys, 2689 noindex) would be
  implemented twice.
- *Backend owns the list of storefront pages*: it does not know the storefront's routes; a custom
  storefront has different ones. (Rendering a list the storefront passes is not that.)
- *Storefront renders `sitemap-pages.xml` itself* (this feature's first draft): the one file outside
  the central filter, so a public 213 rule over `/kontakt` would still be listed (review S3).

## R-2 — Index layout, file names and limits

**Decision**:
- Index at `/sitemap.xml`; files at the **host root**: `/sitemap-<type>-<part>.xml`, `<type>` matching
  `^[a-z][a-z0-9]{1,23}$`, `<part>` 1-based. Types now: `products`, `categories`, `cms`, `blog`; the
  storefront's `pages` (no part: `/sitemap-pages.xml`); reserved for spec 218: `landing`.
- Target **10 000 `<url>` elements per file**; hard ceilings 50 000 URLs and 52 428 800 bytes enforced
  by the renderer (a file over either is never stored).
- A `<loc>` (or an alternate `href`) longer than **2 048 characters** after percent-encoding is not
  listed: the entry and the alternates pointing at it are dropped and logged with the entity id
  (review N2; sitemaps.org limits `<loc>` to 2 048 characters).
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
file toward the byte ceiling); per-language files (OQ-1); truncating an over-long `<loc>` (a different
address).

## R-3 — Generation: off the request path, durable requests, one holder per channel

**Decision** (rewritten after review B1, S5, S6, N7, N8):

- **BullMQ is the clock; the state lives in the stores.** The shape is
  `packages/modules/search/src/backend/services/search-index-sync.ts` and its worker
  `search/src/backend/workers/search-index-sync-worker.ts` (itself the command outbox drain's shape).
  Queue `seo.sitemap`; one Job Scheduler `seo.sitemap.tick` every **10 s**; a **throttled wake** —
  fixed job id `seo.sitemap.wake`, 2 s delay, at most one `add` per second per process, never
  rejecting (search's `createThrottledWake`). Neither job carries data, so a dropped or lost job loses
  a tick, never a request. **Every job is added with `removeOnComplete: true`, `removeOnFail: true`,
  `attempts: 3` and `backoff: { type: 'exponential', delay: 2_000 }`**, and the queue's
  `defaultJobOptions` say the same, so a fixed id is free again the moment its job ends. Attached
  through `ctx.worker`.
- **Scheduling: one long build blocks no other channel** (re-review NF-4). The tick and the wake do no
  channel work themselves: they read what is due (R-4 below, *Scope*) and add one **channel job** per
  channel with work — job id `seo.sitemap.channel.<channelId>`, the same `removeOnComplete` /
  `removeOnFail` / attempts / backoff options, no data beyond the channel id. The worker runs with
  `concurrency: 4` (`SITEMAP_WORKER_CONCURRENCY`), so a ten-minute new generation of channel A
  occupies one slot while B's dirty renders run in another. **At most one full pass (new generation
  or in-place refresh) runs per process at a time**, enforced by an in-process semaphore: a channel
  job that finds the semaphore taken does only its dirty render and leaves its request in place for a
  later tick — so memory stays at one build (SC-002) plus at most three part renders (≈ 6 MB each),
  and several worker processes still build several channels in parallel. A channel job added while
  the same channel's job is active is ignored by BullMQ, which loses nothing: the work is in the
  stores, and the next tick (≤ 10 s) adds the job again once the active one has ended and been
  removed. Within one channel, a running build still delays that channel's own dirty renders — they
  apply to the generation being built anyway.
- **Requests are durable rows, not jobs.** A *new generation* and an *in-place refresh* are requested
  by setting `sitemap_channel_state.generation_requested_at` / `refresh_requested_at` (data-model).
  Setting an already-set request changes nothing, so a second admin "rebuild" while one waits queues
  nothing more (US5-2). A pass clears a request only `WHERE …_requested_at <= <pass start>`, so a
  request that arrives while the pass runs survives it and the next pass honours it (FR-047). **The
  pass start is the database clock** (re-review nit): it is the `now()` the token compare-and-set
  returns, and every request is stamped with the database's `now()` too, so no process clock skew can
  clear a request made after the pass began.
  **Reconcile is not a job**: a tick finds active channels whose `last_reconciled_at` is older than
  6 h and refreshes them (FR-043).
- **Entity marks** are Redis sorted sets drained through an **in-flight claim set** (R-4).
- **One holder per channel: a Redis lease** `seo:sitemap:lease:<channelId>` — `SET NX PX 60000`, a
  heartbeat every 15 s, and a holder trusts its lease only for the TTL less one beat (45 s) after the
  last confirmed extend (search's `SEARCH_INDEX_SYNC_LEASE_*` constants and its `EXTEND` / `RELEASE`
  scripts). Every write of a channel's sitemap — new generation, refresh, dirty render — runs under
  it.
- **Fencing — on every write, not only the flip** (review S5; re-review NF-1). The lease says who
  *should* write; the Postgres token decides who *can*.
  - **Taking the token is a compare-and-set.** After acquiring the lease, the holder reads
    `build_token` (call it `prev`) and runs `UPDATE sitemap_channel_state SET build_token = $ours …
    WHERE sales_channel_id = $c AND build_token IS NOT DISTINCT FROM $prev RETURNING now()`. No row ⇒
    another holder changed the token in between ⇒ the pass stops and writes nothing.
  - **Every write is conditional on the token, in the same transaction.** Each write transaction of a
    holder — a part `INSERT` of a new generation, an in-place part `UPDATE`, a copy-forward, a row
    `DELETE`, the flip, the failure transition, the failure record, clearing a request,
    `last_reconciled_at` — begins with `SELECT 1 FROM sitemap_channel_state WHERE sales_channel_id =
    $c AND build_token = $ours FOR SHARE`; no row ⇒ the transaction rolls back and the holder treats
    its lease as lost. State-row writes carry `WHERE build_token = $ours` themselves. The row lock is
    what closes the race: a new holder's compare-and-set **waits** for any in-flight write transaction
    of the old one and, once it commits, every later write of the old one finds no row. Each is also
    preceded by `guard.isLeaseLost() === false`, which saves work but is not relied on for safety.
  - **A holder deletes only its own generation**: the failure transition deletes `sitemap_file` rows
    `WHERE generation = <the number this holder allocated>` — never "whatever `building_generation`
    names now" — under the token check; a fenced-out holder deletes nothing, and its rows become
    orphans for the next holder's recovery.
  - **A fenced-out holder writes, deletes and marks nothing**, Redis included: it does not complete or
    put back claims, because its in-flight set is keyed by its own token (R-4) and the next holder has
    already moved it back.
  - *The scenario the re-review gave*: A loses its lease; B takes it, compare-and-sets the token
    (waiting for A's open write, if any) and starts `gB`; A's next part insert and its flip find no row
    and roll back; A's failure handler's delete is also fenced and would only ever name A's own
    generation; B's recovery deletes A's orphans; B flips onto complete parts.
- **A channel whose lease is held elsewhere is skipped**: its requests and marks stay where they are
  and the next tick (≤ 10 s) tries again. That is what a dirty render "does while a build holds the
  lock": it is retried after a delay, and loses nothing (review S5).
- **Recovery, at the start of every holder's work on a channel, after the token compare-and-set**
  (review S5; re-review NF-1): the previous holder **died or lost its lease** — it may still be
  running, but the token now fences every write it attempts. (1) Move every other holder's in-flight
  marks of the channel back to pending (search's `requeueInflight`, over the in-flight sets of R-4);
  (2) delete the `sitemap_file` rows of every generation that is neither `served_generation` nor an
  unexpired `retired_generation` — the orphans of a killed or fenced-out build; (3) a state row left
  `status = 'building'` becomes `failed` with `last_failure_code = 'interrupted'` and the generation
  is requested again. All three run under this holder's token. Generation numbers come from
  `generation_seq`, incremented when a build starts and never reused, so an orphan can never collide
  with the unique key even before step (2) runs.
- **Work, under the lease, in this order**: (1) a **new generation** when requested — the first build,
  an origin / language / prefix change (`scope_signature` differs, R-4), or a repack (R-4); (2) an
  **in-place refresh** when requested or due — the 6-hour reconcile, a filter-only change (spec 213
  rule edits, `url_redirects` switched on or off), `seo` switched on; (3) the **dirty render** of
  claimed marks (R-4).
- **New generation**: `g := ++generation_seq`; every present source's type is written part by part
  under `g`; the types of installed-but-off contributors are **copied forward** (R-11); the flip sets
  `served_generation := g` and `retired_generation := <previous>`, `retired_until := now() + 300 s`
  (R-15, review S7), in one statement conditional on the fencing token. Retired rows are deleted by
  the first holder after `retired_until`.
- **In-place refresh** (review S6): every part of every present type is re-listed over its key range,
  filtered, rendered and hash-compared; unchanged bytes write nothing and keep `content_changed_at`.
  A present type with no part gets its part 1; a type whose contributor is absent from the composition
  loses its rows; a type whose contributor is installed but off is left alone (R-11). A part over 2×
  the target, or a type below a quarter of it on average, requests a new generation instead. A
  refresh therefore keeps one copy of the channel on disk and, over unchanged data, writes nothing
  (SC-009).
- **Serving reads only stored rows** and never generates where a queue exists (FR-040).
- **Public FR-044 request, rate-limited** (review B1): a serve that finds no served generation sets
  the request with `UPDATE … SET generation_requested_at = now() WHERE served_generation IS NULL AND
  generation_requested_at IS NULL`, at most once per channel per 30 s per process (an in-memory
  throttle in front of it), then calls the throttled wake. A crawler storm on a never-built channel
  costs at most one row write per 30 s per process and one wake per second.
- **No queue in the composition** (`moduleQueueRedis` undefined — the test harness, a single-process
  development setup): no worker and no lease (one process by definition). The request that finds no
  served generation builds inline; the request that finds the served generation older than
  `staleAfterMs` (default 6 h; the harness sets 0) or the channel in the in-process set `notify`
  writes to in this mode rebuilds inline before answering (review N7). Concurrent requests for one
  channel share one build (single-flight).
- **Boot (worker role only)**: upsert the tick scheduler; request a generation for every active
  channel with no served generation, or whose stored `scope_signature` differs from the one its
  resolved origin, languages and prefixes give now (a `STOREFRONT_BASE_URL` change arrives as a
  restart, not as an event).
- **Scope** (review N8; issue #894): a tick reads what is due — the request and reconcile columns in
  Postgres, the dirty-channel set in Redis — with no tenant context, and opens the system scope
  (`enterSystemScope`) only when there is work, so an idle tick writes no `tenant.escape_hatch` audit
  row. The scope is opened beside `new Worker`, so `check:entry-scope` sees it one hop from the
  processor (search's worker).
- Storage: payload as `text`; Postgres TOAST compresses it at rest (`data-model.md` § *Size and
  retention*).
- Generation is a derived cache: no Command, no audit entry (`command-coverage-ignore` with the same
  reason the current `regenerateForChannel` gives). The admin "rebuild" only sets the request.

**Rationale**: at 500 000 products an inline build is minutes long (SC-002) — longer than any crawler
or proxy waits — so generation must be off the request path. BullMQ is Principle X's mechanism and
`ctx.worker` gives the off-state gate for free; holding the *state* outside BullMQ is what makes a
request impossible to lose, which is the lesson `search` already paid for. Generations give atomic
swaps without one multi-hundred-megabyte transaction; in-place refresh keeps the steady state to one
copy.

**Alternatives rejected**:
- *Fixed-id jobs per channel* (`build:<channelId>`, `dirty:<channelId>`, the first draft, on the
  `rfq-notification-delivery-worker.ts` pattern — review B1): BullMQ ignores an `add` whose id exists
  in **any** state, and that pattern keeps completed and failed jobs, so after the first build every
  rebuild — reconcile, channel triggers, admin, FR-044 — is silently dropped; and even with jobs
  removed on completion, an `add` while the job is *active* is ignored, so a change during a build
  waits for the next reconcile.
- *BullMQ's `deduplication` option*: the same loss while the job is active.
- *A Postgres advisory lock*: a transaction-level lock is released at the first of the build's many
  commits; a session-level lock pins one pooled connection for the build's minutes and leaks if the
  connection returns to the pool still holding it. The Redis lease with a Postgres fencing token is
  the shape the tree already runs and tests (`search`).
- *A full new generation for every reconcile and every 213 change* (first draft — review S6): ~900 MB
  of raw XML per channel at 500 000 × 3 written and deleted four times a day and on every rule edit.
- *On-demand with cache* (today): inline rebuild on the request that finds it stale; fails at scale.
- *Object storage / the assets library*: a new dependency edge and a second store for data that is
  small per file and already per channel.
- *gzip at rest (`bytea`) and `Content-Encoding` passthrough*: TOAST already compresses; passthrough of
  encodings through the storefront proxy is a source of double-encoding bugs (R-15).
- *Redis as the store*: 900 MB of text at 1.5 M URLs is not cache-sized and must survive a flush.

## R-4 — Incremental invalidation

**Decision**:
- Files of entity types are chunked by **entity id** order (keyset). Each stored file records its
  lower bound key (`first_key`, inclusive; part 1 has the empty string); the next part's lower bound
  is its upper bound. Ranges partition the key space, so an entity belongs to exactly one part.
- **A change is a mark** (review B1; search's mark/claim/complete): the `notify` `seo` binds to a source
  writes, for each named channel (every active channel for `salesChannelIds: null`),
  `ZADD seo:sitemap:pending:<channelId>:<type> LT <now> <entityId>` (or the member `*` for
  `entityIds: null`), **then** `SADD seo:sitemap:dirty-types:<channelId> <type>`, **then**
  `SADD seo:sitemap:dirty-channels <channelId>` — in that order, so a pass that sees the channel sees
  its ids — and calls the throttled wake (R-3).
- **Drain, under the channel lease** (R-3): per dirty type, **claim** up to 1 000 ids — one Lua step
  that moves them from pending to `seo:sitemap:inflight:<channelId>:<type>` with their scores —
  **before** reading Postgres; map each id to its part by `first_key`; re-render those parts (`*` ⇒
  every part of the type); on success remove the claimed ids from in-flight; on failure put them back
  in pending. **The in-flight set is keyed by the holder's token** —
  `seo:sitemap:inflight:<channelId>:<type>:<token>`, listed in `seo:sitemap:inflight-keys:<channelId>`
  (re-review nit) — so a stale holder's `ZREM` reaches only its own claims, never the live holder's. A
  crashed or fenced-out holder's in-flight ids go back to pending when the next holder starts (R-3).
- **The dirty-set exit is atomic** (re-review NF-2): after the drain one Lua script runs, per type,
  `if ZCARD pending == 0 then SREM dirty-types <type> end`, and then `if SCARD dirty-types == 0 then
  SREM dirty-channels <channelId> end` — in one script, so no mark can land between the check and the
  removal. With the mark order above, a mark is either visible to the script (its `ZADD` came first,
  so `ZCARD > 0` and nothing is removed) or comes after it (its `SADD` re-adds the type and channel).
  The first draft's "check, then `SREM`" in two round trips could strand an id in `pending` with no
  type left to find it until the reconcile. Marks made while a pass runs stay pending and drain in the
  next pass — none is lost.
- Re-rendering a part re-lists its key range from the source, applies the central pipeline (R-6),
  renders, and compares the content hash: unchanged ⇒ no write, `content_changed_at` kept (FR-014
  stays honest).
- A part that grows past 2× the target, or a type whose parts fall below a quarter of the target on
  average, requests a new generation (repack) instead of splitting in place.
- **Who reports a change: the contributor**, through the source it registered (R-5). Each source is
  built around `createSitemapChangeRelay()`; the registry calls `source.connect(notify)` once when it
  accepts the source; the contributor's own `ctx.subscribe` handlers — registered statically in its
  own composition, on the events it already observes — call `notify({ salesChannelIds, entityIds })`
  after a change. `null` channel ids = every channel; `null` entity ids = the whole type. `seo`'s
  `notify` is a no-op while `seo` is not effectively present, never throws into the contributor's
  subscriber, and otherwise writes the marks above. No list of event names exists anywhere (FR-081).
- **What each built-in contributor reports** (review S4):
  - `products`: **every** `product.{created,updated,archived,deleted}.v1` marks its id. **No field
    filter** (S4 c): `lastmod` is `products.updated_at`, which moves on every update, and the former
    `SITEMAP_PRODUCT_FIELDS` filter lacked `media` — the main image (`gallery.service.ts:417` emits
    `changedFields: ['media']`). A no-op update costs one part re-render and writes nothing (hash
    gating). `SITEMAP_PRODUCT_FIELDS` and `marksSitemapStale` are deleted, not moved.
  - Publication windows: a crossing reaches the source only as the catalogue sweep's
    `product.updated.v1` `['publicationWindow']`, emitted every 5 minutes
    (`publication-window-sweep.ts:42`). The bound is that interval plus the incremental bound (FR-041,
    US2-3) — `seo` adds no sweep of its own.
  - Bulk import (S4 d): `CatalogBulkImportService` emits no product event for the rows it writes, so
    `catalog` calls its products and categories sources' `notify({ salesChannelIds: null, entityIds:
    null })` once when an import run commits — inside `catalog`, with no new event.
  - `categories`: `category.{created,updated,deleted}.v1` → that id (an activation or parent change →
    the whole type, since descendants move); `category.url_keys.updated.v1` (spec 214) → that id;
    `sales_channels.membership_changed` with `entityType: 'category'`.
  - `cms`: `cms.content_changed.v1` with `kind: 'page'` → the whole type; **`settings.value_changed`
    for `homepage_cms_page_slug`** → the whole type (S4 e: the page chosen as home leaves the file and
    the former home page enters it); membership with `entityType: 'cms-page'`.
  - `blog`: `blog.content_changed.v1` (new) → the whole type.
- **Channel-wide changes, handled by `seo` itself** — crawler-policy inputs `seo` owns, not sources.
  Each change names the event that carries it (review N6); payload shapes are verified against their
  emitters in T036.

  | Change (FR-042, FR-071, FR-072) | Event that carries it | Work |
  | --- | --- | --- |
  | channel languages, language prefixes | `sales_channels.identity_changed` `{ channelCode }` (channel create / update) | recompute `scope_signature`; different ⇒ new generation; equal ⇒ nothing |
  | anonymous access | the same event | none for files: R-6 step 2 is evaluated when serving |
  | channel activated, deactivated, deleted, default moved | `sales_channels.lifecycle_changed` `{ channelCode, invalidateAll }` | activated with no served generation ⇒ new generation; deleted ⇒ rows cascade; otherwise nothing (an inactive channel is not served) |
  | storefront address setting | `settings.value_changed` with `settingCode: 'sales_channels.storefront_url'` (`salesChannelIds`; empty with `globalValueUpdated` ⇒ every channel) | signature different ⇒ new generation |
  | `STOREFRONT_BASE_URL` | none — a process restart | boot compares the signature (R-3) |
  | default robots | `settings.value_changed` with `settingCode: 'seo.default_robots'` | none for files (R-6 step 2 at serve); a channel turning indexable with no served generation ⇒ new generation |
  | a public redirect rule | `url_redirects.rules.changed.v1`, `url_redirects.map.compiled.v1` (spec 213) | in-place refresh request; a burst coalesces into one pass |
  | `url_redirects` on / off | `module.activation.changed` for `url_redirects` | in-place refresh request |
  | a contributor switched **on** | `module.activation.changed` for a module that registered a source (the set derived from the registry, never written down) | mark each of its types `*` — only those types are re-rendered (review S10) |
  | a contributor switched **off** | the same event | **nothing**: its types are withheld when served (R-11) |
  | `seo` switched on | `module.activation.changed` for `seo` | in-place refresh request for every active channel (generation where none is served); the 6-hour reconcile is the backstop |

- **Freshness bounds, stated** (review S4 a): an entity change ≤ 2 minutes (tick + one part); a
  publication-window crossing ≤ 5 + 2 minutes; a filter-only channel-wide change (a redirect rule,
  `url_redirects` on / off) ≤ 2 minutes plus one in-place pass over the channel; an origin, language or
  prefix change ≤ 2 minutes plus one full build (SC-002: ≤ 10 minutes at 500 000 × 3). Every channel
  is reconciled at least every 6 hours. Redis is not durable and the in-process EventBus is not
  either; the 6-hour reconcile is the bound for a lost mark, never for a lost request (requests are
  rows, R-3).

**As built** (PR-2; where the code differs from the decision above, this list holds):
- *One claim per type*: the Lua step moves the whole pending set to the holder's in-flight key and the
  holder reads it back 1 000 ids at a time, so all dirty parts of a type are rendered in one pass
  whatever the number of ids. The exit script keeps a channel dirty while any claim on it exists.
- *Categories*: `category.updated.v1`, `category.url_keys.updated.v1` and a category's membership mark
  the whole type (the membership's channel only); created and deleted mark the id. The payloads name
  only the category, its descendants move with it, and the first assignment on a channel or the
  removal of the last one changes the channel's whole list (#2680).
- *Modules switched on or off* are followed through the presence each process installs
  (`effectiveState.onPresenceInstalled`), not through `module.activation.changed`: the event leaves
  before the new presence is installed, so a worker could answer it with the old one, and `seo`'s own
  subscriber is still gated when `seo` is switched on.
- *One rule for a new generation* (`requestOutdated`): never built, or built for another signature, and
  only where the channel advertises a sitemap. A pass over a channel that advertises none clears its
  signature, so a channel that opens again is built anew; identity, lifecycle, storefront address,
  default robots, boot and `seo` switched on all ask this one question.
- *A large dirty render is a full pass*: one that would render more than ten parts of a type (about
  100 000 addresses), or a type that has no file yet, takes the process's one full-pass slot, and
  where it is taken puts its marks back for a later tick. A bulk import marks products and categories
  whole on every channel, and four such renders would otherwise run at once. The bound is a number of
  parts and not a share of the type, so a type of a few files never waits for another channel's build.
- *A failed dirty render* puts its marks back, records the failure and requests a refresh, which is
  tried after five minutes and clears the failure.
- *A part the filters emptied stays*, with no address in it: no index names it, its key range keeps the
  next part from growing past twice the target, and a crawler that holds the index which named it gets
  an empty file instead of a `404`.
- *A file is also cut by its size*, estimated from above while it fills: a new generation aims at half
  of 50 MB, and a refresh that would pass the limit asks for a new generation instead of failing.

**Rationale**: a large shop's ERP sync emits `product.updated.v1` continuously; re-rendering a
10 000-URL part costs seconds, a full build minutes. The owner knows which of its writes change its
pages. Subscriptions stay static and inside each module's own seam, so `check:subscribe-seam` holds
without a ledger entry; the contributor's subscriber is gated on the contributor's presence, which is
the right gate (an absent contributor's type is withheld anyway). A new type — spec 218's `landing` —
brings its own subscriptions with its source and edits nothing in `seo` or the contracts.

**Alternatives rejected**:
- *`markAllStale()` on every change* (today): every product edit invalidates every channel.
- *`SPOP` drain* (first draft — review B1): ids leave Redis before the part is rendered, so a crash
  between the two loses them until the reconcile.
- *A field filter on `product.updated.v1`* (first draft — review S4 c): misses fields that change the
  entry (`media`), and saves nothing that hash gating does not already save.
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
- *A new import-finished event from `catalog`*: a public event for one in-module consumer; the relay
  is in `catalog` already.
- *Re-rendering the whole channel when a contributor turns on or off* (first draft — review S10): off
  needs no work, and on concerns one type.
- *Chunk by `updatedAt`*: every edit moves an entity between files.

## R-5 — Sources are owned by the modules that own the pages: a declared registry, `seoSitemapSourceRegistry`

**Decision**: `seo` owns a contribution registry, `seoSitemapSourceRegistry` (container name, interface
`SitemapSource` in `packages/contracts/src/seo-sitemap.ts`). Contributors push one source per type
from a contribution-only boot hook and declare `nonBindingDependencies: [{ moduleId: 'seo', name:
'seoSitemapSourceRegistry', kind: 'contributes-to', … }]`. The registry enumerates only sources whose
contributing module is effectively present; a build classifies every type by its contributor's
presence (R-11).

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
| `cms` | `cms` | published + active + member pages, per language the page has content in that the channel serves, path from `findStorefrontLinks`' path logic (full path, R19D); the page named by the `homepage_cms_page_slug` setting is omitted (`/` is in the pages file) |
| `blog` | `blog` | blog index, categories and published, active posts of the channel, per language, under the channel's blog prefix (`blogPath`); only where the channel has blog routing (ruling OQ-8) |

`seo` keeps: the channel scope (origin, languages, prefixes), the channel-level gates (inactive,
closed, `noindex`, unconfigured origin), the redirect filter, the noindex hook, de-duplication,
chunking, rendering, storage, serving — all applied to every registered source alike, and to the
storefront's fixed pages (R-6, FR-028).

**Edges**: `catalog` (non-deactivatable) stays in `seo`'s `dependencies` (the meta-tag resolver binds
it). **`cms` moves from `dependencies` to a `degrades-without` edge on `cmsPageReadPort`** (review S8;
R-11): the sitemap no longer reads `cms`, and the meta-tag resolver's one read of it is resolved only
after `effectiveState.isPresent('cms')`. `blog` gains no edge in either direction except
`contributes-to`.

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

## R-6 — What qualifies (the pipeline), applied centrally to every source

**Decision**: a URL is listed iff all hold, applied in this order per rendered part. **These step
numbers are the only numbering** — `contracts/sitemap-sources.md` §2a and R-18 cite them (review N9).
Step 1 is the source's; **steps 2 – 6 are the pipeline's and run over every registered source's
entries and over the storefront's fixed pages, with no per-type branch** (owner ruling 2026-12-17,
FR-028): a source never filters redirects, never consults the channel's robots default and cannot opt
out. Held by T019a with a fixture source that does nothing about redirects.

1. **Source** — the owner's reachability for an anonymous visitor on the channel, now (FR-020 –
   FR-023; R-5 table). Products: exactly today's predicate (member, not archived/deleted, on in the
   language, inside the window, anonymous audience). Product visibility rules (spec 202) act through
   channel membership, so the member check covers the website rule. For `sitemap-pages.xml` the
   "source" is the list of logical paths the storefront passes (R-15), expanded per channel language
   under its prefix, with `x-default` at the unprefixed path exactly as `pageAlternates`
   (`storefront/lib/i18n/locale-path.ts`) declares it.
2. **Channel gate** (seo) — the channel **advertises no sitemap** when any of these holds:
   it is inactive; it is closed (`anonymousAccess = false`); its effective `seo.default_robots` starts
   `NOINDEX`, **or cannot be read** — treated as `NOINDEX` and logged, as `crawler-files.service.ts`'s
   `POLICY_WHEN_UNREADABLE` treats it (review N1); its origin comes from the `fallback` rung of
   `StorefrontAddressService` — an address nobody configured (review S2). The answer is `state: none`
   with `reason` `closed` (inactive or closed) / `noindex` / `origin_unconfigured`; both sitemap addresses answer `404`,
   because an index naming no file is schema-invalid (review S1; ruling OQ-7's outcome — no sitemap
   advertised — unchanged), and `robots.txt` names none. The gate is evaluated when building (nothing
   is built for a gated channel) **and when serving** (authoritative, so a change to anonymous access
   or default robots takes effect at once, with no rebuild).
3. **Redirect filter** (seo, spec 213 R-11): batches of candidates `(rawPath, languageCode,
   logicalPath)` to `urlRedirectMapPort.redirectSources`; `true` ⇒ omitted. Resolved per use only
   after `effectiveState.isPresent('url_redirects')`, never in a `catch` (`degrades-without`). Lazy
   rules are never considered (ruling R2).
4. **Indexability hook** (seo, FR-026): an internal `SitemapIndexability` step that answers "listed"
   for everything today; #2689 implements it over its per-page robots store, in batches. Amended by
   `specs/220-page-robots-canonical/` ruling OQ-7: the step needs one optional `SitemapSource` member,
   `seoEntityType`, set by the catalogue and CMS sources and added in spec 217's own PR-1 together with
   `xDefaultPath: null` whenever a step drops the default-language entry (220 constraint C-1).
5. **De-duplication** by absolute `loc` (review N4): within a part always; across types, a new
   generation and an in-place refresh keep one set of 64-bit `loc` hashes for the whole channel pass
   (≈ 12 MB at 1.5 M URLs, inside SC-002's memory budget) and drop a later type's duplicate with a
   warning naming both types. A dirty render of one part cannot see other types and does not try:
   type addresses are disjoint by construction (products under `/p/`, categories under `/c/`, blog
   under the channel's blog prefix, CMS slugs kept off those by `cms.reserved_slug_segments`), so a
   collision is an owner defect, listed twice for at most 6 hours and logged by the next pass.
6. **Rendering** — alternates written only over the entries that survived 2 – 5, so an alternate
   never points at an omitted address; a `loc` over 2 048 characters is dropped with every alternate
   pointing at it, and logged (review N2); a path carrying `?` or `#` is dropped the same way and
   logged — every listed address is a bare path (R-22, FR-018).

**Rationale**: owners decide reachability; seo decides crawler policy, which it already owns
(robots, `llms.txt`). The redirect filter stays one step of the pipeline as 213's plan asks ("keep the
redirect filter as a step of the rewrite"). Advertising on an unconfigured origin would list another
host's URLs (`http://localhost:3000` in production), which the protocol forbids and crawlers punish.

**Alternatives rejected**: filtering by membership only for categories (lists inactive subtrees);
every category the storefront serves without membership (OQ-6 alternative); *the redirect filter
applied by each source* (213's storefront draft, T060/T062, filtered inside the one walker it had):
every new type would have to remember it, and a type that forgets lists redirected addresses — the
failure FR-028 exists to make impossible; *an empty `<sitemapindex/>` for a gated channel* (first
draft — review S1): sitemaps.org's `siteindex.xsd` requires at least one `<sitemap>`; *the fallback
origin advertised, as today's backend sitemap does* (review S2); *a cross-type `loc` index in
Postgres* so dirty renders can check it (a write per URL to prevent an owner defect the next pass
reports anyway).

## R-7 — `lastmod` (ruling OQ-5: kept, and truthful)

**Decision**: entry `lastmod` = what the source returns as the entity's real modification time, from
columns the owners already record (no new column; verified on the entities named):

| Type | Data source |
| --- | --- |
| products | per language: max of `products.updated_at` (`Product.updatedAt`, `onUpdate`), the channel's `product_channel_scopes.updated_at`, the (channel, language) `product_channel_language_scopes.updated_at`, the effective `product_url_keys.updated_at` |
| categories | `categories.updated_at`; with spec 214, max with the category's URL-key rows unless 214 makes every key write a category write |
| cms | max of `cms_pages.updated_at` and `published_at` when ≤ now — the page has one time for every language (`translations` is JSON on the row) |
| blog posts | max of `blog_posts.updated_at` and `published_at`. Listed when `status = 'published'` **and `active = true`**, assigned to the channel and present in the language — the storefront's own predicate (`blog-storefront-resolver.ts:317`, review N5). Blog has **no scheduling**: a post appears when it is published, by a write that emits `blog.content_changed.v1` |
| blog categories | `blog_categories.updated_at` |
| blog index | the newest `lastModified` among the posts it lists; none when it lists none |
| storefront pages | none |

The first draft's `publishedAt ?? updatedAt` for CMS was wrong: an edit after publication would have
kept the publication time. The first draft also claimed scheduled blog posts; blog has none (N5).
Never generation or request time; absent when unknown. A rebuild over unchanged data moves no entry's
time (held by T017 with a frozen clock). A write that changes a page without moving any of these
columns is a timestamp gap recorded in the PR and fixed in the owner, never papered over with "now".
SEO metadata overrides and reviews do **not** move it (spec 216 R-12 "no sitemap effect"; spec 215 has
no separate review URLs). File `lastmod` in the index = `content_changed_at`, moved only when the
rendered bytes change.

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
entity has ≥ 2 language entries **after** the pipeline. Never across channels, even when two channels
sell the same entity (they are different hosts and different offers; page heads do not cross channels
either). Consequently the sitemap's alternates equal the page head's alternates **restricted to the
language versions the sitemap lists** (SC-007 as qualified — review N3): a language version the
central filter omitted (a redirect rule over it) is still in the page head and is not in the sitemap.

**Rationale**: SC-007 — Google requires sitemap and head alternates to agree on what they both name;
one path builder per type serves both.

**Alternatives rejected**: cross-channel alternates (needs a channel-to-region model that does not
exist; out of scope); alternates only in page heads (works, but the issue asks for them); naming an
omitted version as an alternate (an alternate to an address that redirects).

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
the channel advertises no sitemap (R-6 step 2: inactive, closed, `noindex` or unreadable robots, or an
origin from the `fallback` rung — review S2). The storefront writes `Sitemap: <sitemapUrl>` when it is
a string, none when `null`, none when `seo` answers `MODULE_DISABLED` (FR-050, ruling OQ-3), and falls
back to today's `absoluteUrl('/sitemap.xml')` only when the member is **absent** (an older backend).
`llms.txt` links the same value. The admin preview uses the same answer, so it cannot disagree.

**Rationale**: `robots.txt` is per host; today's line is the deployment's single origin even when a
proxy serves several channels on several hosts. The backend already resolves the origin it stamps
every sitemap URL with; one resolution for both keeps the index and the line on the same host.

**Alternatives rejected**: deriving the origin from the request's `Host` / `X-Forwarded-Host` for
**stamping** (trust and proxy configuration problems; the stamped URLs would still come from the
setting and could disagree) — the request host is used only as a consistency **check** (R-15), where a
spoofed value can only turn the answer into a `503`.

## R-11 — Off-state, and what a build does with a type it cannot rebuild

**Decision**:
- `seo` off: its routes answer `503 MODULE_DISABLED` (the gate); the storefront maps that to `404`
  for `/sitemap.xml` and every file, omits the `Sitemap:` line, and the worker stops (`ctx.worker`).
  Rows are kept; switching on serves the served generation again and requests a refresh (R-4 table;
  FR-070, ruling OQ-3).
- **Unknown is not missing** (review B2; spec 213 R-8's reconcile is the precedent: a source that is
  not there says nothing about its rows). Every `sitemap_file` row records `contributor_module_id`.
  A new generation and an in-place refresh classify each type — every type in the served generation
  and every registered source's type — by `effectiveState.presence(<contributor>)`
  (`packages/platform/src/kernel/lifecycle/effective-state.ts`):

  | Contributor | Source registered for the type | Outcome |
  | --- | --- | --- |
  | effectively present | yes | rebuilt (generation) / refreshed (in place) |
  | effectively present | **no** — failed to register, or refused (duplicate type, malformed) | the build **fails**: `status = failed`, `last_error` names the type and the module, the served generation stays served, logged at `error` |
  | installed but not effectively present (`platformAvailable`, but switched off by the operator or by a binding dependency) | either | **copied forward**: the served rows go into the new generation unchanged — same bytes, same `content_changed_at`; in place: left alone |
  | absent from the composition (`presence` undefined, or `platformAvailable = false`) | — | dropped |

  Serving withholds every row whose `contributor_module_id` is not effectively present (the stored
  column, no registry read), which is FR-071. **Exception — a scope change** (re-review nit): copied
  rows carry the origin, languages and prefixes they were rendered with, so a new generation caused by
  a `scope_signature` change **drops** an off contributor's rows instead of copying them; when the
  contributor is switched on again, its types are rendered whole (a type with no part is rendered
  from part 1 — R-3 *In-place refresh*), exactly as after any switch-on. So a reconcile that runs while `blog` is off keeps the
  blog files for when it returns, and T047 and the admin's `withheld` rows describe rows that exist.
  A built-in source that failed to register while its module is on fails the build rather than
  publishing a sitemap with no products — the refusal `seo`'s binding edge on `catalog` expresses
  (`seo/src/manifest.ts:21-29`). **Retiring a type on purpose**: the contributor keeps registering a
  source that answers nothing for one release; FR-012 then removes the type's rows, and a later release
  may drop the registration.
- `cms` off (review S8; owner ruling OQ-9): `seo`'s **binding** dependency on `cms` is relaxed to a
  `degrades-without` edge on `cmsPageReadPort`. **Every `cms_page` path is gated, not only the rule
  source** (re-review NF-3): in `meta-tag-resolver.service.ts`, `resolve` / `resolveWithSources`,
  `getOverride`, `upsertOverride` and `deleteOverride` check `effectiveState.isPresent('cms')` first
  for `entityType: 'cms_page'` and, while `cms` is off, answer exactly as for an unknown CMS page —
  the same error `loadRuleSource` raises for a page that does not exist — without reading, writing or
  deleting an override and without resolving the port. Stored `cms_page` overrides are **kept**
  (Principle XVII: off is non-destructive) and apply again when `cms` returns. The admin screen's
  entity-type select (`SeoPage.tsx`) offers `cms_page` only while `cms` is present (the admin shell's
  module-presence projection). So `cms` off leaves `seo` on: the sitemap is served, with the `cms` type
  withheld. The `whenAbsent` text says exactly that. (That select feeds `cms_page` ids from a
  `CategorySelect` — a defect already on `master`, unrelated to this feature; raised for its own issue,
  not fixed here.)
- `blog` off: withheld when served, kept by builds (above); switched on ⇒ its type is marked `*` and
  only it is re-rendered (FR-071, review S10).
- `url_redirects` off: the filter step does nothing; `module.activation.changed` requests an in-place
  refresh so formerly omitted addresses return within the bound of R-4 (FR-072; 213: "the sitemaps
  MUST be as before").
- `catalog` is non-deactivatable.
- **Warnings** (ruling OQ-3): switching `seo` off now removes the shop's sitemap-based
  discoverability, which it did not before. The module description the platform modules screen shows
  beside the switch (`SEO/src/manifest.ts` `description` and `module.description` in
  `SEO/i18n/{en,pl}.json`, rendered through `packages/platform/src/lifecycle/module-text.ts`) and the
  documentation's *When the module is switched off* section (`SEO/docs/seo.md` and its Polish copy),
  beside the existing "a channel set to `NOINDEX` becomes indexable again" warning, both say so
  (FR-073, FR-074).

**Alternatives rejected**: a storefront fallback sitemap while `seo` is off (OQ-3 alternative); *a
full build enumerating only present sources* (first draft — review B2: a reconcile while `blog` is off
deletes the blog files, and a source that failed to register drops every URL of its type); *keeping
`seo`'s binding edge on `cms` and extending the OQ-3 warning to `cms`'s description and docs* (the
review's other option): with `cms` one contributor among several, switching it off would still take
every product URL down with it, which no operator switching off content pages expects.

## R-12 — Performance at 500 000 products

**Decision**: a build streams per part — one keyset page of 1 000 entities at a time from the source,
rendered into the current part's buffer; at the target the part is written and released. Peak
memory ≈ one part's string (~6 MB) plus one page of records plus the pass's `loc`-hash set (≈ 12 MB,
R-6 step 5). Product source queries per page: keyset product read with the membership subquery,
`describeChannelAvailability`, `effectiveKeys`, main image — 4 statements per 1 000 products ⇒ ~2 000
statements for 500 000. Redirect filter: one `redirectSources` call per part. An in-place refresh
costs the same reads as a build and, over unchanged data, no write (SC-009). Bench
(`backend/test/perf/seo/sitemap-500k.test.ts`, modelled on
`backend/test/perf/product_feeds/generation-100k.test.ts`) gates SC-002 – SC-004 and SC-009 before
PR-2 merges into the integration branch.

**Measured** (T039, 2026-12-22; a 4-core, 15 GB cloud machine with Postgres and Redis beside the
process; 500 000 products with an image each, in three languages, and a second channel of 10 000):

| Criterion | Result |
| --- | --- |
| SC-001 | 1 500 000 addresses, each once, in 151 files; the largest 10 000 addresses and 6.5 MB |
| SC-002 | full build 225 s with the memory probe running, 183 s without it; live memory +60 MB (limit 256 MB); process +385 MB with the heap limited to 1 GB (limit 512 MB) |
| SC-003 | one change served after 4.4 s, one file written |
| SC-004, during a build in the same process | index p95 58 ms, file p95 122 ms |
| SC-009 | refresh over unchanged data 202 s, nothing written |
| FR-067 | a change on the second channel served after 3.6 s while the first was built |
| Storage | 968 MB of XML in a 28 MB table, 57 MB during a rebuild |

SC-002's two limits come from two runs of `sitemap-500k.test.ts`, each asserting its own:

| Run | Asserted | First build | Live memory | Process |
| --- | --- | --- | --- | --- |
| default: a forced collection each second | live ≤ 256 MB | 270 s | +60 MB | +178 MB, not asserted |
| `NODE_OPTIONS=--max-old-space-size=1024 PERF_SITEMAP_COLLECT=false` | process ≤ 512 MB, heap limited | 196 s | not measured | +373 MB |

(Both of 2026-12-23, beside other work on the machine.) The 385 MB in the table above is an earlier run
of the second kind, on 2026-12-22, which took 182 s; it was printed and not asserted then. Without a
forced collection and under Node's default heap limit the process grew by 1.7 GB: the difference is
garbage V8 had no reason to
collect. The seeded addresses differ only in a number, so real data compresses less than the storage
figure shows. The first run answered the index in 139 ms at the 95th percentile, because a file was
rendered in one synchronous step; it is now rendered in slices.

**Rationale**: removes today's O(n) id sets, `findByIds` over the whole channel and O(n²) offset
paging of the bridge.

## R-13 — Migration and compatibility

**Decision**:
- `https://<host>/sitemap.xml` keeps its address and becomes the index (valid at the same URL; search
  engines accept an index where a urlset was). No new address replaces an old one, so no redirect is
  needed. Resubmitting in Search Console is optional.
- `GET /api/v1/catalog/sitemap.xml` answers the backend index for the request's channel, without
  `sitemap-pages.xml` (ruling OQ-2, **breaking**; the owner asked for breaking changes now, while
  adoption is low); its children are absolute storefront URLs. A channel that advertises no sitemap
  (R-6 step 2) answers **`404`** there as on the storefront (review S1 — an empty index is invalid).
  A custom storefront that proxied it as a flat sitemap must also serve the files at its host root —
  by proxying the file route (`GET /api/v1/storefront/seo/sitemap/files/:name`) behind a root-level
  rewrite, or by rendering the index from `GET /api/v1/storefront/seo/sitemap` as the reference
  storefront does. The upgrade note is marked **Breaking** for custom storefronts, names this proxy
  case and gives the code for both (`contracts/storefront-sitemap-api.md` §3).
- **Precondition**: a channel's sitemap is advertised only on a configured address — the
  `sales_channels.storefront_url` setting or `STOREFRONT_BASE_URL` (review S2); the upgrade note says
  so first.
- `sitemap_cache` is dropped by a `seo` migration (derived data; the first build replaces it).
- Admin `POST …/regenerate` changes from synchronous to `202` + state; `GET …/xml` keeps answering the
  index and gains `?file=`. Admin routes are not a published contract for overlays, but the change is
  in the changeset.
- `SeoCradle.sitemapOptions` changes shape (`staleAfterMs` kept for the no-queue mode, R-3; `baseUrl`
  kept; the generator's other options go with it) — named in the changeset (review N13).
- `@endora-commerce/contracts`: additive (`seo-sitemap.ts`, `sitemapUrl`); `sitemapStatusSchema` keeps
  its members and gains new ones; tiers in R-20.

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
  `renderSitemapIndex` from `@endora-commerce/contracts`, adding `sitemap-pages.xml` first; `ready` ⇒
  `200`; **`none` ⇒ `404`** (review S1); `pending` ⇒ `503` `Retry-After: 120`; `MODULE_DISABLED` ⇒
  `404`; backend unreachable ⇒ `503` `Retry-After: 300`.
- **Origin check** (review S2; owner ruling OQ-11 — the mechanism is R-21): every storefront sitemap
  route asks the backend's manifest first and sends the host the request was served on
  (`request.nextUrl.host`, which Next derives from the `Host` / forwarded host the deployment's proxy
  sets) in the header `x-sitemap-request-host`. **The backend compares and records**; the manifest
  answers `hostCheck: 'mismatch'` when the hosts differ, and the storefront then answers `503`
  `Retry-After: 300` and logs `sitemapOriginMismatch` with both values — the files would list another
  host's URLs. The check never changes what is stamped (R-10).
- `storefront/next.config.js` `rewrites().beforeFiles`: `/:file(sitemap-[a-z][a-z0-9]{1,23}(?:-[1-9][0-9]{0,4})?\\.xml)`
  → `/seo-sitemaps/:file`; `storefront/app/seo-sitemaps/[file]/route.ts` streams `sitemap-pages.xml`
  from `GET /api/v1/storefront/seo/sitemap/pages?path=…` (passing `SITEMAP_STATIC_ROUTES`; review S3)
  and any other name from the backend file route, forwarding `ETag` / `If-None-Match` and answering
  `304`. **When the filter removes every fixed page** (re-review nit), the pages route answers `404`
  and the index omits `sitemap-pages.xml`: the storefront sends its `SITEMAP_STATIC_ROUTES` as `path`
  parameters on the manifest call too, and the manifest answers `pagesUrlCount`; `0` ⇒ the file is
  not named. An index left with no file at all answers `404` (R-6 step 2's reasoning: an empty index
  is invalid).
- `storefront/middleware.ts` treats the file names as files (no language parsing, no redirect step);
  spec 213's `PROTECTED_PATHS` gains the pattern; `RESERVED_TOP_LEVEL_SEGMENTS` gains `sitemap.xml`
  and `seo-sitemaps` (both now directories under `app/`); `robots-directive.ts`' matcher excludes the
  files as it excludes `sitemap.xml`.
- **Cache lifetimes that cannot mix builds** (review S7): the index `Cache-Control: public,
  max-age=300` (and the `404` of a gated channel likewise, so a policy change shows within 5
  minutes); **files `Cache-Control: public, no-cache`** with a strong `ETag` (`content_hash`) and
  `Last-Modified` — a shared cache keeps the bytes but revalidates on every use, which costs a `304`.
  After a generation flip the previous generation stays answerable for 300 s (`retired_generation`,
  R-3), so an index cached just before the flip still names files that answer. Names are not
  generation-qualified.
- **Compression on the wire** (review N14): the backend answers `identity`; the storefront asks the
  backend for `identity` (`Accept-Encoding: identity`) and Next compresses towards the client (`next
  start`'s default `compress`); a deployment proxy in front may do it instead. The backend's legacy
  route is uncompressed unless the deployment's proxy compresses.

**Rationale**: Route Handlers can answer `404`/`503` and stream bytes, which a `MetadataRoute.Sitemap`
cannot (the `robots.txt` precedent of spec 144). `beforeFiles` rewrites win over the CMS catch-all.

**Alternatives rejected**: `max-age=3600` on files with `max-age=300` on the index (first draft —
review S7: a shared cache pairs a fresh index with stale files, or names a part the flip deleted);
generation-qualified names such as `sitemap-products-3.g42.xml` (Search Console reports per file
name, and a name that changes every build resets every per-file report); comparing the origin with
`siteUrl()` (one origin per deployment — wrong for a storefront serving several channel hosts).

## R-16 — Checks

**Decision**: no new `check-*` script. `check:storefront-indexability` is pointed at
`storefront/lib/seo/sitemap-routes.ts`; `SITEMAP_STATIC_ROUTES` loses `/blog` and `/search` (R-22), and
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
rule's live source kept (213 ruling R2) — is carried by this feature's central filter (R-6 step 3,
FR-028), applied to every source and to the storefront's fixed pages, and SC-006 parity then holds by
construction. When 217's PR-4 is implemented (task T055a):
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

## R-19 — Release gating, documentation per PR, and storefronts already scaffolded

**Decision**:
- **An integration branch** (review S9), as `specs/213-url-redirects/` `tasks.md` T000 does:
  `integration/217-sitemap-index`, created from `origin/master`. PR-1 … PR-6 each target it and are
  reviewed on their own; only the complete series merges into `master`, in one merge request opened
  after PR-6, after the backend suite (`backend-suite.yml`, `workflow_dispatch`) has run on the
  integration branch (D-198 keeps it off pull requests). The branch is brought up to date with
  `master` between PRs. **Why**: PR-1 removes `seo`'s staleness subscriptions (T026) whose replacement
  is PR-2, and PR-4 removes `/blog` from the static routes (T051) whose replacement is PR-3's blog
  source — no release may contain part of the series.
- **Order on the integration branch**: PR-1, then PR-2 and PR-3 (either order), then PR-4 (needs PR-3
  merged), PR-5 (needs PR-1), PR-6 last.
- **Documentation per PR in both languages** (review S11): `specs/conventions/module-documentation.md`
  requires the Polish page and its translation-cache pin in the **same** merge request as the English
  edit, so every PR that edits a module's `docs/` (T030, T041, T048, …) updates
  `docs/i18n/pl/…` and `docs/translation-cache/pl/` and runs `check:docs-translations`. PR-6 completes
  the pages; it does not translate what earlier PRs left English.
- **Storefronts scaffolded before this release** (review S12; D-195 — a scaffolded storefront is a copy
  and does not follow releases) keep their own `app/sitemap.ts`: the 5 000-product cap, no 213 filter,
  and a sitemap that survives `seo` off. The upgrade note gets an **adoption** section listing what to
  delete (`app/sitemap.ts`, the `test/seo/sitemap-*.test.ts` it owns) and what to copy from the
  reference storefront (`app/sitemap.xml/route.ts`, `app/seo-sitemaps/[file]/route.ts`,
  `lib/seo/sitemap-routes.ts`, `lib/seo/sitemap-proxy.ts`) or edit (`next.config.js` rewrite,
  `middleware.ts`, `app/reserved-segments.ts`, `lib/seo/robots-system-rules.ts`, `robots-txt.ts`,
  `llms-txt-base.ts`, `crawler-policy.ts`, `robots-directive.ts`), and states what such a storefront
  serves until it adopts.

**Alternatives rejected**: "PR-1 and PR-4 in the same release" as a rule written in a plan (first
draft — review S9): nothing enforces it, and it missed the PR-1 → PR-2 and PR-3 → PR-4 gaps; English
fragments per PR translated in PR-6 (first draft — review S11: the convention forbids it).

## R-20 — Contract surface tiers

**Decision** (review S13; `specs/conventions/contract-surface.md`):
- `SitemapSource`, `SitemapEntity`, `SitemapEntry`, `SitemapSourceChannel` and `SitemapChange` are
  **additive-only** entries. Contributors *supply* `SitemapSource`, `SitemapEntity` and `SitemapEntry`
  (direction `write`), so each may gain **only optional members**; `SitemapSourceChannel` is read by
  contributors (direction `read`) and may gain members.
- `sitemapManifestSchema.state` and `.reason`, and the admin `state` and `advertised` enums, are closed
  sets a consumer reads, so each ships with the D-302 marker **in this release** (a marker and a new
  member cannot ship together). **The marker goes on the exported `type … = z.infer<typeof …>` alias**,
  which is what D-302 reads — each marked enum is its own exported schema constant with its own
  exported alias; a comment on the `z.enum` constant does not count (re-review nit). The same holds for
  `hostCheck`, `failureCode` and the admin `hostCheck.state` added by owner rulings OQ-11 / OQ-12.
  Marker text:
  `@extensible unknown values: treat as "no sitemap advertised" and show the value as text.` (admin:
  `… show the value as text.`). That is what lets `reason` gain, say, a #2689 value later.
- `createSitemapChangeRelay`, `renderSitemapIndex`, `SITEMAP_TYPE_RE`, `SITEMAP_FILE_NAME_RE`:
  **stable**.
- Verification runs `check:port-shape` and `check:release-intent -- --since origin/master` (T031 and
  every later verification task).

**Alternatives rejected**: leaving the tiers implicit (the review's finding: a required member added
to `SitemapSource` later would break every contributor's compile).

## R-21 — The owner's rulings on the review's consequences: visibility in the admin

Owner rulings OQ-9 – OQ-12 and the restated OQ-7 (`spec.md` § *Owner rulings*, 2026-12-17). OQ-9
(R-5, R-11) and OQ-10 (R-4) need nothing beyond what those sections already say. OQ-11 and OQ-12 were
accepted **on condition of visibility**, decided here.

**Decision — how the storefront's host mismatch reaches the admin (OQ-11, FR-065)**: the backend
detects it **on the manifest request the storefront already makes**.
- Every storefront sitemap route (`/sitemap.xml`, `sitemap-pages.xml`, every file) first calls
  `GET /api/v1/storefront/seo/sitemap` and sends `x-sitemap-request-host: <request.nextUrl.host>` — the
  host the crawler's request was served on. The storefront does not compare anything itself.
- `seo` compares that host (lower-cased, default port removed) with the host of the channel's
  resolved origin. Equal ⇒ `hostCheck: 'ok'`; different ⇒ `hostCheck: 'mismatch'`, and the storefront
  answers `503`; header absent (a custom storefront that does not send it, an older storefront) ⇒
  `hostCheck: 'unchecked'`, and nothing is recorded.
- On a mismatch `seo` records, in **its own table** `sitemap_channel_host_check` (one row per
  channel), `mismatch_host` (the host, validated as a hostname and truncated to 253 characters —
  anything else is recorded as `invalid`) and `mismatch_at`; on a match, `match_at`. **It is not build
  state** (re-review NF-1 check): it is written by the serve path, not by a lease holder, touches no
  build column and so takes no token; keeping it off `sitemap_channel_state` also keeps crawler
  traffic from contending for the row lock that fences the builds. Writes are throttled to one per channel
  per state per 60 s per process, so a crawler storm costs one `UPDATE` a minute. It logs the named
  event `seo.sitemap.host_mismatch` at **warn** with the channel code, the configured host and the host
  seen, throttled the same way.
- The admin shows "Host header does not match" while `mismatch_at` is within the last 24 hours and
  later than `match_at`, or while both are within 24 hours (some requests match, some do not —
  the state is shown with both times). It clears by itself 24 hours after the last mismatch.
- **Trust** (final review D2): the reference storefront sets the header on its server-to-server call,
  but `GET /api/v1/storefront/seo/sitemap` is a **public** route, so **any client can send
  `x-sitemap-request-host` with any value**. The recorded host is therefore a *claim by a requester*,
  not a fact about crawlers, and everything downstream is worded and bounded that way. What a forged
  header can do: raise the admin's "Host header does not match" for the channel, with the (validated)
  claimed host — at most one `sitemap_channel_host_check` write per channel per state per minute per
  process, shown for 24 h after the last one — and add throttled `seo.sitemap.host_mismatch` warn
  lines. What it cannot do: change the answer to any other request (each request's `hostCheck` is
  computed from its own header and stored nowhere it is read back), choose or change the channel (XII:
  the channel is resolved from `x-sales-channel` / the host map, never from this header), or hide a
  real mismatch (a forged matching host only sets `match_at`, and the state stays `mismatch` while any
  mismatch is within 24 h — R-21's "both within 24 hours" rule). The admin copy says "a sitemap
  request reported host …" and tells the operator to check the proxy *if* the host is theirs.
  *Rejected (reviewer's optional suggestion)*: record a mismatch only on calls carrying the
  storefront's server credential — the storefront has no credential for its backend calls today
  (`storefront/lib/sealed-cookie.ts`'s `STOREFRONT_COOKIE_SECRET` seals cookies and is never sent to
  the backend), so this would add a new shared secret, a `secret` Setting and a deployment step for a
  diagnostic whose worst abuse is a misleading warning that clears itself.
- **Principles**: XI — the state row is `@GlobalEntity()` and public per-channel data, as the rest of
  the sitemap; the manifest route runs with `salesChannelAccess: 'open'` and no organisation. XII — the
  channel is the request's resolved channel (`x-sales-channel` / host map), never a value from the new
  header, which is only compared. I — the storefront calls only `seo`'s published route; no module
  boundary moves, no new port.

**Alternatives rejected**:
- *The storefront reports a mismatch with a separate `POST` to the backend*: a new unauthenticated
  write route open to anyone, and a second call that can fail independently of the answer it
  describes.
- *The backend reads `X-Forwarded-Host` of the storefront's own call*: that is the backend's host as
  the storefront addressed it, not the crawler's; the storefront would have to forward the crawler's
  host anyway, which is this decision with a header name that proxies rewrite.
- *Log only in the storefront* (the first draft): nobody reads the storefront's log for weeks — the
  reason for the owner's condition.

**Decision — "Storefront URL not set" (OQ-11, FR-064)**: no new mechanism — `origin_source = fallback`
is already the gate (R-6 step 2). The admin row shows `advertised: 'origin_unconfigured'` with the fix;
`seo` logs `seo.sitemap.origin_unconfigured` at **warn**, once per channel per hour per process, when a
build, a refresh or a manifest request meets it.

**Decision — a failed rebuild is visible (OQ-12, FR-066)**: `sitemap_channel_state` records
`last_failure_code` (`source_missing` | `interrupted` | `redirects_unreadable` | `render_error` | `error`) and, for
`source_missing`, `last_failure_type` and `last_failure_module` — **written in the failure transition,
under the holder's token** (R-3 *Fencing*): a fenced-out holder records no failure, and `interrupted`
is written by the next holder under its own token during recovery. The admin row shows the code, the type
and module for `source_missing`, and the age of the served sitemap (`servedGeneratedAt`, and its age in
seconds computed by the backend so the card needs no clock rules). `seo` logs `seo.sitemap.build_failed`
at **error** with the same fields; `interrupted` is logged at error by the holder that recovers it. A
failure is cleared by the next successful build or refresh.

**Admin copy** (`contracts/admin-api.md` §6): every state has a title and a one-line fix in
`SEO/i18n/en.json` and `pl.json`; the card's error state names the fix (UX laws,
`.claude/skills/ux-laws/SKILL.md`), and `endora-commerce-designer` reviews the card's states before the
admin PR merges (task T063a).

## R-22 — Search pages are never listed (owner ruling OQ-13)

**Ruling** (`spec.md` § *Owner rulings*, OQ-13, 2026-12-17; from the scope of
`specs/218-filter-landing-pages/` ruling OQ-2): the sitemap never lists a search page, with or without
a query. The owner confirmed the consequence the same day: `/search` is `noindex, follow` in every
state with no canonical and no alternates, `llms.txt` stops naming it, and there is no `check-estate`
exception.

**Decision**:
- `SITEMAP_STATIC_ROUTES` becomes `/`, `/catalog`, `/kontakt`. No source lists a search address:
  `/search` is a storefront route, no module contributes it, and the reserved top-level segments keep
  a CMS page from taking it.
- **No listed address carries a query or a fragment** — a pipeline rule (R-6 step 6), not a per-source
  promise: an entry whose path contains `?` or `#` is dropped with its alternates and logged. The
  pages route already refuses such a `path` (`^/[a-z0-9][a-z0-9/-]{0,254}$`, `storefront-sitemap-api.md`
  §2a). So `/catalog?q=…` can never be listed: the catalogue appears only at `/catalog`, its canonical
  (the catalogue page canonicalises every query state to the bare path —
  `storefront/app/(catalog)/catalog/page.tsx`), and the same holds for every listing state 218 marks
  `noindex`.
- **The search page agrees with the sitemap.** `check:storefront-indexability` holds the sitemap's
  route lists and the pages' indexability equal in both directions, with no ledger (`check-inventory.md`
  row): an indexable `/search` that the sitemap omits would be a finding. So PR-4 makes
  `storefront/app/(catalog)/search/page.tsx` declare `robots: { index: false, follow: true }` in every
  state — bare and with a query — with **no canonical and no language alternates** (218's rule: never
  a `noindex` beside a canonical). This robots answer is **route-declared** — a constant of the
  search page, not read from any setting — because search noindex is structural, not an operator
  choice. `specs/218-filter-landing-pages/` PR-9's setting covers only the filter threshold of
  `/c/<slug>` and `/catalog`; it has no search-results setting and does not touch the search page, so
  217 PR-4 and 218 PR-9 edit disjoint files and land in either order.
- `llms.txt` lists its pages from `SITEMAP_STATIC_ROUTES` (`storefront/lib/seo/llms-txt-base.ts`), whose
  test holds `LLMS_TXT_PAGE_TITLES` equal to that list, so the `'/search': 'Search'` title goes with it.

**Alternatives rejected**: listing the bare `/search` and relying on the page directive for queries (a
sitemap entry for a page with nothing to index); omitting `/search` while the page stays indexable
(an indexability-check finding, and a contradiction between sitemap and page); filtering query
addresses per source (a source that forgets lists them — the R-6 argument).

