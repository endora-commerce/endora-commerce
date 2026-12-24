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

## 5. Upgrade data step (same migration, research R-8, ruling OQ-1, review B1/S1/N3)

```text
G = ^[a-z0-9]+(-[a-z0-9]+)*$ , length ≤ 160
live = categories where deleted_at is null, in getCategoryTree's depth-first order
       (reachable first; then sort_order, created_at, id at each level)

target(c)  = c.slug                                   if c.slug matches G
           = slugify(c.slug, { maxLength: 160 })     otherwise   -- contracts' one slug builder
           = 'category-' + first8hex(c.id)            if that is empty
servedAt(s) = the first live category in that order whose stored slug is exactly s, if reachable
tieAt(s)    = servedAt(s) was decided against another reachable holder by created_at / id
              (their depth-first positions differ only below an equal sort_order)

for each category c, top-down (parents before children):
  group = live categories with target = target(c)
  keeper(group) = first by: [stored slug = target and servedAt(target) = it]
                            > [servedAt(its own stored slug) = it]  > the rest ; then the order above
  if c = keeper:  final(c) = target(c)
  else:           cand = trimHyphens(cut160(final(parent(c)) + "-" + target(c)))   -- root: target(c)
                  while cand ∈ (stored slugs ∪ planned finals): cand = cut(target…) + "-" + n  (n = 2, 3, …)
                  final(c) = cand
  if final(c) ≠ c.slug:
     reason = grammar               if c.slug ∉ G and final(c) = target(c)
            | duplicate             if c.slug ∈ G
            | grammar_and_duplicate otherwise
     tie    = keeper decided against c by created_at / id between two reachable members, or tieAt(c.slug)
     tie_category_id = the keeper            if the first holds   -- ruling Q1, 2026-12-21
                     | servedAt(c.slug)      if tieAt(c.slug) and c is not it
                     | the first holder servedAt(c.slug) was tied with, if c is it
                     | null                  if not tie
     legacy_redirect = c.slug ∉ G and servedAt(c.slug) = c
     insert category_upgrade_slug_renames row; c.slug = final(c)
finally: one do $$ … $$ block raises a NOTICE for each row inserted by this run (renamed_at = this run)
then: drop index if exists categories_parent_slug_unique;
      create unique index if not exists categories_slug_live_unique
```

DDL for `category_upgrade_slug_renames` and its indexes is `if not exists`, because `down()` keeps the
table: `up → down → up` must succeed and, finding nothing to change, insert nothing (re-review N-B).

Written in TypeScript inside `up()` — `this.execute` reads the live rows (id, parent, slug,
`sort_order`, `created_at`, `is_active`), the plan is computed in memory (a tree of at most tens of
thousands of rows), and parameterised `update categories` / `insert into
category_upgrade_slug_renames` statements apply it (research R-8). It writes only `catalog`'s own
tables, so `check:module-boundary` R2 is satisfied. Deterministic and idempotent: a second run finds
every slug inside G and unique, and writes nothing. `down()` drops `category_url_keys` and restores
the per-parent index; renamed slugs stay renamed and the record stays (doc block says so).

## 5a. `category_upgrade_slug_renames` (new) — entity `CategoryUpgradeSlugRename` (ruling OQ-1, review B1/S1/S2)

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `category_id` | uuid | no | **no FK** — the record outlives a later delete of the category |
| `old_slug` | varchar(160) | no | the stored slug before the upgrade, exactly as it was (case and all) |
| `new_slug` | varchar(160) | no | the slug the upgrade gave it |
| `reason` | varchar(24) | no | `grammar` \| `duplicate` \| `grammar_and_duplicate` (check constraint) |
| `tie` | boolean | no | the storefront's order between this category and another holder was undefined (S1) |
| `tie_category_id` | uuid | yes | the other category of the tie, which the category panel's warning names (US3 scenario 4; coordinator ruling Q1, 2026-12-21); `null` when `tie` is false. **No FK**, as `category_id`: the read answers only its id once that category is deleted. Added in place on the unreleased integration branch, `create table` plus `add column if not exists` like `legacy_redirect_revert` |
| `legacy_redirect` | boolean | no | `old_slug` is outside the key grammar and the storefront served this category there: the resolve answers it with a 308 to the category's effective address (research R-21, ruling OQ-5). Set false by `category.former_spelling.disable` |
| `legacy_redirect_disabled_at` | timestamptz | yes | when an operator switched the 308 off (the row itself is never deleted) |
| `legacy_redirect_revert` | jsonb | yes | the disable's `RevertRecord` (`{ recordId, before, after }`), kept until its undo spends it — the Command's own operation row (`specs/conventions/audit-state.md` §4); `null` when never disabled or undone (review of PR #2719, item 3) |
| `renamed_at` | timestamptz | no | the migration's `now()` |
| `announcing_at` | timestamptz | yes | the announce job's claim on the row, a 10-minute lease (research R-22) |
| `announced_at` | timestamptz | yes | set by the announce job **after** the row's events were emitted (at-least-once) |

Indexes: `(category_id)`; **unique** `(old_slug) where legacy_redirect` — the resolve's legacy
lookup, and the guarantee that one old spelling leads to one category; `(renamed_at, id) where
announced_at is null` for the announce job. Written by the upgrade migration (rows), by the
announce job (`announcing_at`, `announced_at` only) and by the `category.former_spelling.disable` Command
(`legacy_redirect`, `legacy_redirect_disabled_at`, `legacy_redirect_revert` only; undo restores them from the kept record); read by `GET …/categories/:id/url-keys` (`upgradeRenames`), the
resolve (legacy step) and the upgrade note's queries. `down()` keeps it. `@GlobalEntity()`; rows are
created only by the migration (a schema upgrade, not a domain write — research R-8, plan.md
§ *Complexity Tracking*) and never deleted.

## 5b. Operator queries for the upgrade note (read-only; review B1, S1)

Before upgrading — slugs outside the key grammar:

```sql
select id, parent_category_id, slug from categories
where deleted_at is null and slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
order by slug;
```

Before upgrading — duplicate groups (exact and case-only; the migration also groups spellings that
normalise alike, e.g. `akcesoria_ogrod` and `akcesoria-ogrod`), and **ties** the operator can remove
by giving the siblings distinct `sort_order` values:

```sql
with recursive t as (
  select id, slug, is_active as reachable, array[sort_order] as sort_path, array[id] as id_path
  from categories where parent_category_id is null and deleted_at is null
  union all
  select c.id, c.slug, c.is_active and t.reachable, t.sort_path || c.sort_order, t.id_path || c.id
  from categories c join t on c.parent_category_id = t.id where c.deleted_at is null
)
select lower(a.slug) as key, a.id, b.id as other_id,
       (a.reachable and b.reachable
        and a.sort_path[d.i] = b.sort_path[d.i]) as tie
from t a
join t b on lower(a.slug) = lower(b.slug) and a.id < b.id
cross join lateral (
  select min(i) as i from generate_series(1, least(cardinality(a.id_path), cardinality(b.id_path))) i
  where a.id_path[i] is distinct from b.id_path[i]
) d
order by key;
```

(`d.i` is the level where the two categories' ancestor chains part; equal `sort_order` there means
the storefront's order between them was heap order. A null `d.i` — one is the other's ancestor — is
never a tie.)

After upgrading:

```sql
select category_id, old_slug, new_slug, reason, tie, tie_category_id, legacy_redirect, renamed_at, announced_at
from category_upgrade_slug_renames order by renamed_at, old_slug;
```

T007 runs the first two against its fixture and asserts that the first lists exactly the rows the
migration records with a `grammar*` reason, and that the second's `tie` agrees with the migration's
`tie` flag for every exact or case-only duplicate pair — and that a tied row's `tie_category_id` is
the pair's other member (ruling Q1).

## 6. Audit state

`category.former_spelling.disable` (ruling OQ-5): `before` `{ renameId, categoryId, oldSlug, legacyRedirect: true }`,
`after` the same with `legacyRedirect: false` and `disabledAt` — the row persists, so the after-state
is the record with the flag cleared. Undoable: the pre-state is kept in the Command's revert record,
and undo emits `category.url_keys.updated.v1` as the Command does.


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
