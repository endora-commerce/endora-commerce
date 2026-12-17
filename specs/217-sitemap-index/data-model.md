# Data model: Sitemap index per sales channel

All tables are owned by `seo` and created by **one** `seo` migration scaffolded with
`pnpm --filter backend run migration:new` (timestamped; no number is assigned here —
`specs/conventions/module-migrations.md`). Both entities are `@GlobalEntity()`: a sitemap is public,
per-channel data with no organisation scope (Principle XI's guard classifies them global, as
`SitemapCache` is today). The migration depends only on `seo`'s own earlier migrations and on the
platform's `sales_channels` table (foreign key), which is migrated before any module.

## Dropped

`sitemap_cache` (`seo/src/backend/entities/sitemap-cache.entity.ts`) — derived data, replaced by the
two tables below; dropped in the same migration. `down` recreates it empty.

## `sitemap_channel_state`

One row per sales channel that has ever been asked for a sitemap.

| Column | Type | Notes |
| --- | --- | --- |
| `sales_channel_id` | uuid PK, FK → `sales_channels(id)` ON DELETE CASCADE | |
| `served_generation` | integer NULL | the generation readers serve; `NULL` = never built |
| `building_generation` | integer NULL | set while a full build writes; cleared on flip or failure |
| `status` | varchar(16) NOT NULL default `'idle'` | `idle` \| `queued` \| `building` \| `failed` — `CHECK` constraint |
| `last_built_at` | timestamptz NULL | completion time of `served_generation` |
| `last_failed_at` | timestamptz NULL | |
| `last_error` | text NULL | operator-safe message (no stack), ≤ 2 000 chars |
| `origin` | text NULL | the storefront origin the served generation was stamped with |
| `origin_source` | varchar(16) NULL | `setting` \| `env` \| `fallback` |
| `updated_at` | timestamptz NOT NULL | |

State transitions: `idle|failed → queued` (enqueue) → `building` (worker takes the advisory lock) →
`idle` (flip: `served_generation := building_generation`, `last_built_at := now()`) or `failed`
(`building_generation` rows deleted, `served_generation` untouched). An incremental render does not
change `status`.

## `sitemap_file`

One row per file of a generation.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `sales_channel_id` | uuid NOT NULL FK → `sitemap_channel_state(sales_channel_id)` ON DELETE CASCADE | |
| `generation` | integer NOT NULL | |
| `type` | varchar(24) NOT NULL | `^[a-z][a-z0-9]{1,23}$`; never `pages` (storefront-only); no enumerated `CHECK` — the registry decides which types exist (FR-081) |
| `part` | integer NOT NULL | ≥ 1 |
| `first_key` | text NOT NULL | inclusive lower bound of the entity ids in the part; `''` for part 1 |
| `url_count` | integer NOT NULL | ≤ 50 000 (`CHECK`) |
| `byte_size` | integer NOT NULL | ≤ 52 428 800 (`CHECK`) |
| `content_hash` | char(64) NOT NULL | SHA-256 of `payload`; the HTTP `ETag` |
| `content_changed_at` | timestamptz NOT NULL | moved only when `content_hash` changes; the index `lastmod` |
| `rendered_at` | timestamptz NOT NULL | |
| `payload` | text NOT NULL | the `<urlset>` document |

- Unique `(sales_channel_id, generation, type, part)`.
- Index `(sales_channel_id, generation, type, first_key)` for id → part lookup.
- Listing the index reads every column **but** `payload` (MikroORM `lazy: true` on the property).

Validation: a renderer that would produce `url_count > 50 000` or `byte_size > 52 428 800` throws
before the write; the `CHECK`s are the backstop.

## Redis keys (not durable; the 6-hour reconcile is the bound)

| Key | Type | Content |
| --- | --- | --- |
| `seo:sitemap:dirty:<channelId>:<type>` | set | entity ids, or `*` for the whole type |
| `seo:sitemap:dirty-channels` | set | channel ids with pending marks |
| BullMQ queue `seo-sitemap` | queue | job ids `build:<channelId>`, `dirty:<channelId>`; scheduler `reconcile` (every 6 h) |

## Contract types (`packages/contracts/src/seo-sitemap.ts`)

`SitemapSource`, `SitemapSourceChannel`, `SitemapEntity`, `SitemapEntry`, `SitemapChange`,
`SitemapChangeNotify`, `createSitemapChangeRelay`, `SITEMAP_TYPE_RE`, `SITEMAP_FILE_NAME_RE`, the public
and admin Zod schemas, `renderSitemapIndex` — see `contracts/sitemap-sources.md` and
`contracts/storefront-sitemap-api.md`. The contracts hold **no** list of sitemap types and **no** list
of change events (FR-081): `type` is a validated string, not a union.

## Where `lastmod` comes from (ruling OQ-5, FR-033)

No column is added: every built-in type's modification time is already recorded by its owner. The
per-type data source is `contracts/sitemap-sources.md` §2 (`products`, `product_channel_scopes`,
`product_channel_language_scopes`, `product_url_keys`, `categories`, `cms_pages`, `blog_posts`,
`blog_categories` — each `updated_at`, plus `published_at` where a publication makes the page
appear). `sitemap_file.content_changed_at` is the file-level time in the index and moves only when the
rendered bytes change.

## Changes to other modules' data

None. `blog` adds an event (no table); `catalog`, `cms` and `blog` add boot-time contributions.
