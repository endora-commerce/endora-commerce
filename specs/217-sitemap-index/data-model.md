# Data model: Sitemap index per sales channel

All tables are owned by `seo` and created by **one** `seo` migration scaffolded with
`pnpm --filter backend run migration:new` (timestamped; no number is assigned here —
`specs/conventions/module-migrations.md`). All three entities are `@GlobalEntity()`: a sitemap is public,
per-channel data with no organisation scope (Principle XI's guard classifies them global, as
`SitemapCache` is today). The migration depends only on `seo`'s own earlier migrations and on the
platform's `sales_channels` table (foreign key), which is migrated before any module.

Revised after the architecture review of PR #2696 (2026-12-17): durable requests, fencing token,
generation sequence and retired generation (B1, S5, S7 — `research.md` R-3), the contributor column
(B2 — R-11), and *Size and retention* (S6).

## Dropped

`sitemap_cache` (`seo/src/backend/entities/sitemap-cache.entity.ts`) — derived data, replaced by the
tables below; dropped in the same migration. `down` recreates it empty.

## `sitemap_channel_state`

One row per sales channel that has ever been asked for a sitemap.

| Column | Type | Notes |
| --- | --- | --- |
| `sales_channel_id` | uuid PK, FK → `sales_channels(id)` ON DELETE CASCADE | |
| `served_generation` | integer NULL | the generation readers serve; `NULL` = never built |
| `retired_generation` | integer NULL | the previous served generation, still answerable until `retired_until` (R-15, review S7) |
| `retired_until` | timestamptz NULL | flip time + 300 s (the index's `max-age`); its rows are deleted by the first holder after it |
| `building_generation` | integer NULL | set while a new generation is written; cleared on flip or failure |
| `generation_seq` | integer NOT NULL default 0 | the last generation number allocated; incremented when a build starts, **never reused**, so a killed build's orphans cannot collide with a later build (review S5) |
| `build_token` | uuid NULL | fencing token of the lease holder writing now; taken by compare-and-set; **every** holder write is conditional on it (§ *Fencing*, R-3) |
| `status` | varchar(16) NOT NULL default `'idle'` | `idle` \| `queued` \| `building` \| `failed` — `CHECK` constraint |
| `generation_requested_at` | timestamptz NULL | a durable request for a new generation (first build, origin / language / prefix change, repack, admin rebuild, FR-044); cleared by a pass only `WHERE generation_requested_at <= <pass start>` (review B1) |
| `refresh_requested_at` | timestamptz NULL | a durable request for an in-place refresh (filter-only change, `seo` switched on); same clearing rule |
| `last_reconciled_at` | timestamptz NULL | completion of the last generation or refresh; the tick refreshes a channel when it is older than 6 h (FR-043) |
| `last_built_at` | timestamptz NULL | completion time of `served_generation` |
| `last_failed_at` | timestamptz NULL | |
| `last_error` | text NULL | operator-safe message (no stack), ≤ 2 000 chars; `interrupted` for a killed build; names type and module for a missing source (R-11) |
| `origin` | text NULL | the storefront origin the served generation was stamped with |
| `origin_source` | varchar(16) NULL | `setting` \| `env` \| `fallback`; `fallback` is never advertised (R-6 step 2) |
| `last_failure_code` | varchar(24) NULL | `source_missing` \| `interrupted` \| `render_error` \| `error`; cleared by the next successful build or refresh (owner ruling OQ-12, R-21) |
| `last_failure_type` | varchar(24) NULL | with `source_missing`: the content type that has no source |
| `last_failure_module` | varchar(64) NULL | with `source_missing`: the contributing module |
| `scope_signature` | char(64) NULL | SHA-256 of origin + channel languages + prefixes the served generation was built with; a different value requests a new generation (R-4) |
| `updated_at` | timestamptz NOT NULL | |

**State transitions** (every holder write fenced — § *Fencing*):
- request: `idle|failed → queued` (a `…_requested_at` set to the database's `now()`; setting it again
  changes nothing) — written by serve, admin and triggers, not by a holder, so unfenced;
- `queued → building`: a holder acquired the channel's Redis lease, took the token by compare-and-set
  (the returned `now()` is the pass start), allocated `building_generation := ++generation_seq` (a
  refresh allocates none);
- `building → idle`: flip (`retired_generation := served_generation`, `retired_until := now() + 300 s`,
  `served_generation := building_generation`, `last_built_at := last_reconciled_at := now()`), in one
  statement `WHERE build_token = <ours>`;
- `building → failed`: `WHERE build_token = <ours>`; the rows of **the generation this holder
  allocated** deleted (never of whatever `building_generation` names), `served_generation` untouched,
  `last_error` and the failure record written;
- **recovery**: a holder that finds `status = building` after its compare-and-set knows the previous
  holder **died or lost its lease** (it may still run, fenced) — `failed` with `last_failure_code =
  'interrupted'` and `generation_requested_at := now()`; rows of any generation other than served and
  unexpired retired are deleted (R-3, review S5, re-review NF-1).

## Fencing (re-review NF-1)

| Write | Fence |
| --- | --- |
| take the token | `UPDATE … SET build_token = $ours WHERE sales_channel_id = $c AND build_token IS NOT DISTINCT FROM $prev RETURNING now()`; no row ⇒ stop |
| any state-row write of a holder (flip, failure, failure record, clear request, `last_reconciled_at`, `generation_seq`) | `… WHERE sales_channel_id = $c AND build_token = $ours`; no row ⇒ lease lost |
| part `INSERT` / copy-forward / in-place `UPDATE` / `DELETE` | in a transaction that first runs `SELECT 1 FROM sitemap_channel_state WHERE sales_channel_id = $c AND build_token = $ours FOR SHARE`; no row ⇒ rollback, lease lost |
| failure delete | `DELETE FROM sitemap_file WHERE sales_channel_id = $c AND generation = <own allocated number>`, fenced as above |

The `FOR SHARE` lock makes a new holder's compare-and-set wait for an in-flight write of the old one;
after it commits, the old holder's next write finds no row. Requests (unfenced) and the host check
(another table) never take part.

A dirty render and an in-place refresh do not change `status`.

## `sitemap_channel_host_check` (owner ruling OQ-11, R-21)

One row per channel whose sitemap was requested with `x-sitemap-request-host`. Written by the serve
path, never by a build, so not fenced and never locked against one (re-review NF-1).

| Column | Type | Notes |
| --- | --- | --- |
| `sales_channel_id` | uuid PK, FK → `sitemap_channel_state(sales_channel_id)` ON DELETE CASCADE | |
| `mismatch_host` | varchar(253) NULL | the last host seen that differed from the configured origin's host, validated as a hostname (else `invalid`) |
| `mismatch_at` | timestamptz NULL | when it was last seen; written at most once a minute per channel per process |
| `match_at` | timestamptz NULL | when a request on the configured host was last seen; same throttle |

## `sitemap_channel_host_check` (owner ruling OQ-11, R-21)

One row per channel whose sitemap was requested with `x-sitemap-request-host`. Written by the serve
path, never by a build, so not fenced and never locked against one (re-review NF-1).

| Column | Type | Notes |
| --- | --- | --- |
| `sales_channel_id` | uuid PK, FK → `sitemap_channel_state(sales_channel_id)` ON DELETE CASCADE | |
| `mismatch_host` | varchar(253) NULL | the last host seen that differed from the configured origin's host, validated as a hostname (else `invalid`) |
| `mismatch_at` | timestamptz NULL | when it was last seen; written at most once a minute per channel per process |
| `match_at` | timestamptz NULL | when a request on the configured host was last seen; same throttle |

## `sitemap_channel_host_check` (owner ruling OQ-11, R-21)

One row per channel whose sitemap was requested with `x-sitemap-request-host`. Written by the serve
path, never by a build, so not fenced and never locked against one (re-review NF-1).

| Column | Type | Notes |
| --- | --- | --- |
| `sales_channel_id` | uuid PK, FK → `sitemap_channel_state(sales_channel_id)` ON DELETE CASCADE | |
| `mismatch_host` | varchar(253) NULL | the last host seen that differed from the configured origin's host, validated as a hostname (else `invalid`) |
| `mismatch_at` | timestamptz NULL | when it was last seen; written at most once a minute per channel per process |
| `match_at` | timestamptz NULL | when a request on the configured host was last seen; same throttle |

## `sitemap_file`

One row per file of a generation.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `sales_channel_id` | uuid NOT NULL FK → `sitemap_channel_state(sales_channel_id)` ON DELETE CASCADE | |
| `generation` | integer NOT NULL | |
| `type` | varchar(24) NOT NULL | `^[a-z][a-z0-9]{1,23}$`; never `pages` (rendered per request from the storefront's list, R-15); no enumerated `CHECK` — the registry decides which types exist (FR-081) |
| `contributor_module_id` | varchar(64) NOT NULL | the module whose source produced the rows; serving withholds rows whose contributor is not effectively present, and a build classifies the type by this module's presence (R-11, review B2) |
| `part` | integer NOT NULL | ≥ 1 |
| `first_key` | text NOT NULL | inclusive lower bound of the entity ids in the part; `''` for part 1 |
| `url_count` | integer NOT NULL | ≤ 50 000 (`CHECK`) |
| `byte_size` | integer NOT NULL | ≤ 52 428 800 (`CHECK`) |
| `content_hash` | char(64) NOT NULL | SHA-256 of `payload`; the HTTP `ETag` |
| `content_changed_at` | timestamptz NOT NULL | moved only when `content_hash` changes; the index `lastmod`; carried unchanged by a copy-forward |
| `rendered_at` | timestamptz NOT NULL | |
| `payload` | text NOT NULL | the `<urlset>` document |

- Unique `(sales_channel_id, generation, type, part)`.
- Index `(sales_channel_id, generation, type, first_key)` for id → part lookup.
- Listing the index reads every column **but** `payload` (MikroORM `lazy: true` on the property).
- An in-place write is `UPDATE … WHERE id = $1 AND content_hash = $old` by the holder of the current
  fencing token; a render whose bytes did not change writes nothing.

Validation: a renderer that would produce `url_count > 50 000` or `byte_size > 52 428 800` throws
before the write; the `CHECK`s are the backstop.

## Size and retention (review S6)

| Quantity | Estimate at 500 000 products × 3 languages on one channel |
| --- | --- |
| URLs | 1 500 000 product entries, plus categories, CMS and blog (≈ 1 % more) |
| Raw XML per entry | ≈ 600 B with three alternates and an image (R-2) |
| Raw XML per channel copy | ≈ 900 MB in ≈ 150 parts of 10 000 URLs (≈ 6 MB each) |
| On disk per channel copy | ≈ 150 – 250 MB, assuming TOAST compression of 4 – 6 : 1 on this highly repetitive XML; **T039 measures it** (`pg_total_relation_size('sitemap_file')`) and the PR records the figure |
| Steady state | **one** copy per channel: reconcile and filter-only changes re-render in place, hash-gated (R-3) |
| Peak | two copies, plus the retired one for ≤ 300 s, only during a new generation (first build, origin / language / prefix change, repack) |
| Writes per reconcile over unchanged data | **none** (SC-009) |
| Writes per entity change | one part (≈ 6 MB raw) when its bytes change |

Retention: the served generation always; the retired generation until `retired_until`; nothing else
(orphans are deleted by the next holder, R-3). A deleted channel cascades.

## Redis keys (queued mode only; not durable — marks are bounded by the 6-hour reconcile, requests are rows)

| Key | Type | Content |
| --- | --- | --- |
| `seo:sitemap:pending:<channelId>:<type>` | sorted set | entity ids (or `*` for the whole type), score = first-mark time (`ZADD LT`) |
| `seo:sitemap:inflight:<channelId>:<type>:<token>` | sorted set | ids claimed by the holder with that token **before** it reads; removed on success, moved back to pending on failure or by the next holder (R-4); keyed by token so a stale holder touches only its own claims |
| `seo:sitemap:inflight-keys:<channelId>` | set | the in-flight keys of the channel, for recovery |
| `seo:sitemap:dirty-types:<channelId>` | set | types with pending marks on the channel |
| `seo:sitemap:dirty-channels` | set | channels with pending marks; a type and a channel leave their sets only through the atomic exit script (R-4, re-review NF-2) |
| `seo:sitemap:lease:<channelId>` | string, `PX 60000` | the holder's token; heartbeat 15 s, trusted 45 s after the last confirmed extend |
| BullMQ queue `seo.sitemap` | queue | scheduler `seo.sitemap.tick` (every 10 s), the wake job `seo.sitemap.wake`, and one channel job `seo.sitemap.channel.<channelId>` per channel with work (worker `concurrency: 4`, one full pass per process — R-3, re-review NF-4); all `removeOnComplete: true`, `removeOnFail: true`, `attempts: 3`, exponential backoff from 2 s; neither carries data |

No-queue mode keeps none of these: an in-process set of stale channels and a per-channel single-flight
(R-3).

## Contract types (`packages/contracts/src/seo-sitemap.ts`)

`SitemapSource`, `SitemapSourceChannel`, `SitemapEntity`, `SitemapEntry`, `SitemapChange`,
`SitemapChangeNotify`, `createSitemapChangeRelay`, `SITEMAP_TYPE_RE`, `SITEMAP_FILE_NAME_RE`, the public
and admin Zod schemas, `renderSitemapIndex` — see `contracts/sitemap-sources.md` and
`contracts/storefront-sitemap-api.md`; tiers in `research.md` R-20. The contracts hold **no** list of
sitemap types and **no** list of change events (FR-081): `type` is a validated string, not a union.

## Where `lastmod` comes from (ruling OQ-5, FR-033)

No column is added: every built-in type's modification time is already recorded by its owner. The
per-type data source is `contracts/sitemap-sources.md` §2 (`products`, `product_channel_scopes`,
`product_channel_language_scopes`, `product_url_keys`, `categories`, `cms_pages`, `blog_posts`,
`blog_categories` — each `updated_at`, plus `published_at` where a publication makes the page
appear). `sitemap_file.content_changed_at` is the file-level time in the index and moves only when the
rendered bytes change.

## Changes to other modules' data

None. `blog` adds an event (no table); `catalog`, `cms` and `blog` add boot-time contributions;
`seo`'s manifest edge on `cms` changes from binding to `degrades-without` (R-5, R-11).
