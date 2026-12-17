# Data model: Category URL keys (feature 214)

Owner: `catalog`. Every table is `@GlobalEntity()` (platform-global, channel-scoped configuration —
research R-15). Migration: one, scaffolded by
`pnpm --filter backend run migration:new -- --module catalog --name category_url_keys` (no number is
chosen; `specs/conventions/module-migrations.md`), registered with `composer:generate`.

## 1. `categories` (existing) — what changes

| Column | Change |
| --- | --- |
| `slug` varchar(160) | **Meaning**: the category's **Global URL key**. **Constraint**: `categories_parent_slug_unique` (per parent, live) is replaced by `categories_slug_live_unique` — `create unique index … on "categories" ("slug") where "deleted_at" is null`. The plain index `categories_slug_index` stays. |

No column is added. The entity's doc comment (`category.entity.ts`) is rewritten: "`slug` is the
Global URL key, unique among live categories; Channel and Channel × language keys are
`category_url_keys` rows; the one writer is `CategoryUrlKeyService`."

## 2. `category_url_keys` (new) — entity `CategoryUrlKey`

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `category_id` | uuid | no | FK → `categories(id)` `on delete cascade` |
| `sales_channel_id` | uuid | no | FK → `sales_channels(id)` `on delete cascade` (kernel table; no manifest edge needed) |
| `language_code` | varchar(16) | yes | `null` = the **Channel key**; else the **Channel × language key**, in the channel's spelling |
| `key` | varchar(160) | no | normalised (NFC, lower case), grammar `^[a-z0-9]+(?:-[a-z0-9]+)*$` |
| `created_at` | timestamptz | no | |
| `updated_at` | timestamptz | no | |

Constraints and indexes (raw SQL in the migration, no `@Unique` on the entity — the product
precedent):

- `category_url_keys_one_category_per_channel_key` — `exclude using gist ("sales_channel_id" with =,
  "key" with =, "category_id" with <>)` (I-1; `btree_gist` is already installed by
  `20261030T113904_catalog_scope_model_url_keys.ts`, the migration repeats
  `create extension if not exists btree_gist` for a database that skipped nothing but is safe).
- `category_url_keys_category_channel_unique` — unique `(category_id, sales_channel_id) where
  language_code is null` (one Channel key per category and channel).
- `category_url_keys_category_channel_language_unique` — unique `(category_id, sales_channel_id,
  lower(language_code)) where language_code is not null`.
- `category_url_keys_channel_key_idx` — `(sales_channel_id, key)` (resolution).
- `category_url_keys_key_idx` — `(key)` (Global-key check I-2).
- `category_url_keys_category_idx` — `(category_id)`.

Rows of a **deleted** category are removed by the delete Command (keys released, FR-005; listed in
the audit entry). Rows of a **deactivated** category stay. Rows whose language the channel no longer
offers stay ("No longer applies") and keep reserving their key.

## 3. Invariants (held by `CategoryUrlKeyService.lockAndCheck`, research R-3)

- **I-1** one live category per (channel, key) among key rows — the exclusion constraint.
- **I-2** a Global key: no other live category's Global key (unique index) and no other live
  category's key row on any channel (writer).
- **I-3** a key row: no other live category's Global key (writer).
- **I-4** grammar and normalisation (writer, and the Zod schema at the edge).

The exclusion constraint does not see `categories.deleted_at`; the delete Command removing the rows
is what releases them, so the constraint never holds a deleted category's key.

## 4. Derived values (not stored)

- **Effective key** at (C, L) = C×L row of L → C row → `slug` (`effectiveKeyAt`, reused).
- **Effective logical path** = `categoryLogicalPath(effectiveKey)` = `/c/<encodeURIComponent(key)>`.
- **Reachable** = `deleted_at is null and is_active` and every ancestor the same (the tree's rule).
- **Live addresses** at (C, L) = the logical paths of a reachable category's current keys at L —
  its effective key, its Channel key, its Global key (`classifyCategoryPaths`). A key that is only
  another language's effective key is not live at L.
- **Address moves** are not computed by `catalog`: spec 213 derives them by comparing its
  known-addresses table with `categoryStorefrontPaths` (213 R-8).

## 5. Upgrade data step (same migration, research R-8, ruling OQ-1)

```text
for each slug S held by ≥ 2 live categories:
  rank them: reachable first; then depth-first position in the tree as getCategoryTree orders it
             (sort_order, created_at, id at each level)
  rank 1 keeps S
  every other category c:
    candidate = trimHyphens(cut160(parentSlug(c) + "-" + S))   -- root: S
    while candidate is any live slug or a planned new slug: candidate = cut(S…) + "-" + n (n = 2, 3, …)
    c.slug = candidate
then: drop index categories_parent_slug_unique; create unique index categories_slug_live_unique
```

Written as SQL (a recursive CTE for the depth-first rank, a loop in PL/pgSQL `do $$ … $$` for the
suffixes) inside `up()`; it writes only `categories`, which `catalog` owns (its migrations already
alter it), so `check:module-boundary` R2 is satisfied. Deterministic and idempotent (a second run
finds no duplicates). `down()` drops `category_url_keys` and restores the per-parent index; renamed
slugs stay renamed (doc block says so).

## 5a. `category_upgrade_slug_renames` (new) — entity `CategoryUpgradeSlugRename` (ruling OQ-1)

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `category_id` | uuid | no | **no FK** — the record outlives a later delete of the category |
| `old_slug` | varchar(160) | no | the shared slug the category lost |
| `new_slug` | varchar(160) | no | the slug the upgrade gave it |
| `renamed_at` | timestamptz | no | the migration's `now()` |

Index `(category_id)`. Written only by the upgrade migration (one row per rename, in the same
`do $$ … $$` block that renames, with a `raise notice` per rename as a best-effort echo); read by
`GET …/categories/:id/url-keys` (`upgradeRenames`) and by the upgrade note's query. `down()` keeps
it. `@GlobalEntity()`; never written by a Command (it records a schema upgrade, not a domain write —
research R-8).

## 6. Audit state

All values may be recorded (platform-global records, `specs/conventions/audit-state.md`).

| Command | `before` / `after` adds |
| --- | --- |
| `category.create` | `after.urlKeys: [{ channelId, languageCode, key }]` when any were sent |
| `category.update` (incl. via `PATCH` with `channelUrlKeys`) | `slug` (as today) and `urlKeys` lists, sorted by channel then language; `changedFields` includes `urlKeys`; `after.confirmedRedirectShadows` (keys and rule ids the operator confirmed, ruling OQ-4a) when any |
| `category.url_keys.set` (new, port) | `{ slug, urlKeys }` before and after, plus `issues` (skipped keys) in `after` |
| `category.delete` | `before.urlKeys` (released) |
| `catalog.categories.import` | `after.urlKeys: { written, skipped }` counts beside today's row counts |

A `category.update` whose only payload is `channelUrlKeys` that change nothing writes no entry
(`skipAudit`), as today's no-op threshold patch.

## 7. Events

| Event | Payload | Emitted by | Consumers |
| --- | --- | --- | --- |
| `category.url_keys.updated.v1` (new) | `{ categoryId }` (+ `eventId`, `occurredAt` envelope) | every Command whose key write changed something | `catalog` (storefront revalidation), `megamenu` (cache drop), `seo` (`markAllStale`), `url_redirects` (spec 213: recompile + reconcile through the category source's `changeEvents`) |
| `category.updated.v1` (existing) | unchanged | additionally when the Global key changed through any writer | as today (search re-index, revalidation, price lists), and `url_redirects` through `changeEvents` |
