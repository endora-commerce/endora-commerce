import { Migration } from '@mikro-orm/migrations';
import { slugify } from '@endora-commerce/contracts';

/**
 * Feature 214 — category URL keys per sales channel and language (`specs/214-category-url-keys/`
 * data-model.md §2, §5, §5a; research R-8, R-21; rulings OQ-1, OQ-5; review B1, S1, N3, N-B).
 *
 * 1. `category_url_keys` — a category's Channel (`language_code` null) and Channel × language
 *    keys. One live category per (channel, key) is the exclusion constraint (I-1); `btree_gist`
 *    is installed by `20261030T113904_catalog_scope_model_url_keys.ts`, repeated `if not exists`.
 * 2. `category_upgrade_slug_renames` — the durable record of every slug this migration changes,
 *    the audit substitute of a data step that runs outside the Command Bus (plan.md § *Complexity
 *    Tracking*, Constitution XIII exception). Created `if not exists`, because `down()` keeps it.
 * 3. The data step, in TypeScript ({@link planCategorySlugUpgrade}): every live slug is brought
 *    into the key grammar with `slugify` — the one slug builder `check:diacritic-folds` holds; no
 *    SQL-side copy of it exists — and de-duplicated on the result. The category the storefront
 *    served at a spelling keeps it; every other member becomes `<parent's final slug>-<slug>`
 *    (cut to 160, trailing hyphens trimmed), else `-2`, `-3` …; a root takes `-2`, `-3` …. Every
 *    change is one record row (reason, `tie` and the other category of the tie, `legacy_redirect`)
 *    and one `NOTICE`, raised by a closing `do` block over the rows this run inserted, so the plan
 *    and its echo cannot disagree.
 * 4. `categories_parent_slug_unique` (per parent) is replaced by `categories_slug_live_unique` —
 *    a Global key is unique among all live categories.
 *
 * Deterministic and idempotent: a second run finds every slug inside the grammar and unique, and
 * plans, writes and records nothing. `up → down → up` works: every create is `if not exists`, the
 * swap is `drop index if exists` / `create unique index if not exists`, and a spelling an earlier
 * run recorded with a legacy redirect, re-created in between and respelled again, moves the
 * redirect to the newer record (the older one's flag is cleared).
 *
 * `down()` drops `category_url_keys` and restores the per-parent index. **It keeps the renamed
 * slugs and keeps `category_upgrade_slug_renames`** — the record outlives a rollback. After
 * `down()` an old spelling no longer resolves: the rolled-back storefront serves stored slugs by
 * exact match, and the stored slug is the new one.
 *
 * It writes only `catalog`'s own tables (`check:module-boundary` R2). It is the one file outside
 * `CategoryUrlKeyService` that assigns `categories.slug`, excepted by path in
 * `backend/test/unit/catalog/category-url-key-writer-ownership.test.ts`.
 */

/** The key grammar (data-model §5 `G`). */
const KEY_GRAMMAR = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEY_MAX = 160;

/** One live category as the data step reads it. */
export interface UpgradeCategoryRow {
  id: string;
  parentId: string | null;
  slug: string;
  sortOrder: number;
  /** Compared as text in ISO order; any monotonic string of the timestamp works. */
  createdAt: string;
  isActive: boolean;
}

export type UpgradeRenameReason = 'grammar' | 'duplicate' | 'grammar_and_duplicate';

/** One planned change: what the record row and the `update` carry. */
export interface UpgradeRename {
  categoryId: string;
  oldSlug: string;
  newSlug: string;
  reason: UpgradeRenameReason;
  tie: boolean;
  /**
   * The other category of a tie, `null` when `tie` is false (coordinator ruling Q1, 2026-12-21; US3
   * scenario 4): for a member the keep decision went against by `created_at` / `id`, the keeper;
   * else, for the category the storefront served at the old spelling, the first holder it was tied
   * with; else that served holder.
   */
  tieCategoryId: string | null;
  legacyRedirect: boolean;
  /** Whether the category keeps its group's spelling (applied after the others, see `up()`). */
  keeper: boolean;
}

function inGrammar(slug: string): boolean {
  return slug.length <= KEY_MAX && KEY_GRAMMAR.test(slug);
}

/** A slug cut to `max` characters with trailing hyphens trimmed. */
function cut(value: string, max: number): string {
  return value.slice(0, max).replace(/-+$/, '');
}

/**
 * The plan of the data step — pure, so the migration and its test share one implementation.
 *
 * The order is the storefront tree's (`getCategoryTree`): reachable categories first, then the
 * rest, each depth-first with siblings by `sort_order`, then `created_at`, then `id` — the tie
 * break the tree never had (review S1).
 */
export function planCategorySlugUpgrade(rows: readonly UpgradeCategoryRow[]): UpgradeRename[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map<string | null, UpgradeCategoryRow[]>();
  for (const row of rows) {
    // A live category under a missing or deleted parent hangs from the root: it is in no tree.
    const parent = row.parentId !== null && byId.has(row.parentId) ? row.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(row);
    children.set(parent, list);
  }
  const sibling = (a: UpgradeCategoryRow, b: UpgradeCategoryRow): number =>
    a.sortOrder - b.sortOrder || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const list of children.values()) list.sort(sibling);

  // Depth-first walk: the chain of ancestors (ids, sort orders) and reachability of every row.
  const chain = new Map<string, { ids: string[]; sortOrders: number[]; reachable: boolean; depthFirst: number }>();
  let position = 0;
  const visit = (parentId: string | null, ids: string[], sortOrders: number[], reachable: boolean): void => {
    for (const row of children.get(parentId) ?? []) {
      if (chain.has(row.id)) continue; // a cycle in corrupt data: walk each row once
      const rowReachable = reachable && row.isActive && (row.parentId === null || byId.has(row.parentId));
      const entry = { ids: [...ids, row.id], sortOrders: [...sortOrders, row.sortOrder], reachable: rowReachable, depthFirst: position++ };
      chain.set(row.id, entry);
      visit(row.id, entry.ids, entry.sortOrders, rowReachable);
    }
  };
  visit(null, [], [], true);
  // Rows in a parent cycle are never reached from a root: give them a place after everything else.
  for (const row of [...rows].sort(sibling)) {
    if (!chain.has(row.id)) chain.set(row.id, { ids: [row.id], sortOrders: [row.sortOrder], reachable: false, depthFirst: position++ });
  }
  const at = (id: string) => chain.get(id)!;
  const order = [...rows].sort(
    (a, b) => Number(at(b.id).reachable) - Number(at(a.id).reachable) || at(a.id).depthFirst - at(b.id).depthFirst,
  );
  const rank = new Map(order.map((row, index) => [row.id, index]));

  /** Two reachable categories whose depth-first positions differ only below an equal `sort_order`. */
  const tieBetween = (a: string, b: string): boolean => {
    const ca = at(a);
    const cb = at(b);
    if (!ca.reachable || !cb.reachable) return false;
    const depth = Math.min(ca.ids.length, cb.ids.length);
    for (let level = 0; level < depth; level++) {
      if (ca.ids[level] !== cb.ids[level]) return ca.sortOrders[level] === cb.sortOrders[level];
    }
    return false; // one is the other's ancestor
  };

  // servedAt(s): the first reachable holder of the exact spelling, in the tree's order.
  const holders = new Map<string, UpgradeCategoryRow[]>();
  for (const row of order) {
    const list = holders.get(row.slug) ?? [];
    list.push(row);
    holders.set(row.slug, list);
  }
  const servedAt = (slug: string): string | null => {
    const first = holders.get(slug)?.[0];
    return first && at(first.id).reachable ? first.id : null;
  };
  /**
   * `tieAt(s)` of data-model §5 as the holder it names: the first holder of `slug`, in the tree's
   * order, the served one was tied with; `null` when there is none.
   */
  const tiedWithServedAt = (slug: string): string | null => {
    const served = servedAt(slug);
    if (served === null) return null;
    return (holders.get(slug) ?? []).find((other) => other.id !== served && tieBetween(served, other.id))?.id ?? null;
  };

  const target = (row: UpgradeCategoryRow): string => {
    if (inGrammar(row.slug)) return row.slug;
    const spelled = slugify(row.slug, { maxLength: KEY_MAX });
    return spelled.length > 0 ? spelled : `category-${row.id.replace(/-/g, '').slice(0, 8)}`;
  };
  const targets = new Map(rows.map((row) => [row.id, target(row)]));

  // Keepers: one per target spelling.
  const groups = new Map<string, UpgradeCategoryRow[]>();
  for (const row of order) {
    const key = targets.get(row.id)!;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const classOf = (row: UpgradeCategoryRow, key: string): number => {
    if (row.slug === key && servedAt(key) === row.id) return 0;
    if (servedAt(row.slug) === row.id) return 1;
    return 2;
  };
  const keeperOf = new Map<string, UpgradeCategoryRow>();
  for (const [key, members] of groups) {
    const ranked = [...members].sort((a, b) => classOf(a, key) - classOf(b, key) || rank.get(a.id)! - rank.get(b.id)!);
    keeperOf.set(key, ranked[0]!);
  }

  // Every spelling a candidate must avoid: each live stored slug, each group's kept spelling, and
  // each rename already planned.
  const reserved = new Set<string>([...rows.map((row) => row.slug), ...keeperOf.keys()]);
  const finals = new Map<string, string>();
  const plan: UpgradeRename[] = [];
  // Top-down: the tree's order puts every parent before its children (N3).
  const topDown = [...rows].sort((a, b) => at(a.id).depthFirst - at(b.id).depthFirst);
  for (const row of topDown) {
    const key = targets.get(row.id)!;
    const keeper = keeperOf.get(key)!;
    let final: string;
    if (keeper.id === row.id) {
      final = key;
    } else {
      const parentFinal = row.parentId !== null && byId.has(row.parentId) ? finals.get(row.parentId) : undefined;
      const base = parentFinal !== undefined ? cut(`${parentFinal}-${key}`, KEY_MAX) : key;
      let candidate = base;
      for (let n = 2; reserved.has(candidate); n++) {
        const suffix = `-${n}`;
        candidate = `${cut(base, KEY_MAX - suffix.length)}${suffix}`;
      }
      final = candidate;
      reserved.add(final);
    }
    finals.set(row.id, final);
    if (final === row.slug) continue;
    const grammatical = inGrammar(row.slug);
    const reason: UpgradeRenameReason = grammatical ? 'duplicate' : final === key ? 'grammar' : 'grammar_and_duplicate';
    const decidedByOrder =
      keeper.id !== row.id && classOf(keeper, key) === classOf(row, key) && tieBetween(keeper.id, row.id);
    // The other category of the tie (ruling Q1): the keeper the decision went to, else the holder
    // the storefront served at the old spelling, else — this row being that holder — its partner.
    const tiedWithServed = tiedWithServedAt(row.slug);
    const tieCategoryId = decidedByOrder
      ? keeper.id
      : tiedWithServed === null
        ? null
        : servedAt(row.slug) === row.id
          ? tiedWithServed
          : servedAt(row.slug);
    plan.push({
      categoryId: row.id,
      oldSlug: row.slug,
      newSlug: final,
      reason,
      tie: tieCategoryId !== null,
      tieCategoryId,
      legacyRedirect: !grammatical && servedAt(row.slug) === row.id,
      keeper: keeper.id === row.id,
    });
  }
  return plan;
}

export class Migration20261217T205641CatalogCategoryUrlKeys extends Migration {
  override async up(): Promise<void> {
    await this.execute(`create extension if not exists btree_gist;`);

    // --- 1. category_url_keys ------------------------------------------------
    await this.execute(`
      create table if not exists "category_url_keys" (
        "id" uuid not null,
        "category_id" uuid not null,
        "sales_channel_id" uuid not null,
        "language_code" varchar(16) null,
        "key" varchar(160) not null,
        "created_at" timestamptz not null,
        "updated_at" timestamptz not null,
        constraint "category_url_keys_pkey" primary key ("id"),
        constraint "category_url_keys_category_id_foreign" foreign key ("category_id")
          references "categories" ("id") on delete cascade,
        constraint "category_url_keys_sales_channel_id_foreign" foreign key ("sales_channel_id")
          references "sales_channels" ("id") on delete cascade,
        constraint "category_url_keys_one_category_per_channel_key"
          exclude using gist ("sales_channel_id" with =, "key" with =, "category_id" with <>)
      );
    `);
    await this.execute(`
      create unique index if not exists "category_url_keys_category_channel_unique"
        on "category_url_keys" ("category_id", "sales_channel_id") where "language_code" is null;
    `);
    await this.execute(`
      create unique index if not exists "category_url_keys_category_channel_language_unique"
        on "category_url_keys" ("category_id", "sales_channel_id", lower("language_code")) where "language_code" is not null;
    `);
    await this.execute(`create index if not exists "category_url_keys_channel_key_idx" on "category_url_keys" ("sales_channel_id", "key");`);
    await this.execute(`create index if not exists "category_url_keys_key_idx" on "category_url_keys" ("key");`);
    await this.execute(`create index if not exists "category_url_keys_category_idx" on "category_url_keys" ("category_id");`);

    // --- 2. category_upgrade_slug_renames (kept by down()) ---------------------------
    await this.execute(`
      create table if not exists "category_upgrade_slug_renames" (
        "id" uuid not null default gen_random_uuid(),
        "category_id" uuid not null,
        "old_slug" varchar(160) not null,
        "new_slug" varchar(160) not null,
        "reason" varchar(24) not null,
        "tie" boolean not null,
        "tie_category_id" uuid null,
        "legacy_redirect" boolean not null,
        "legacy_redirect_disabled_at" timestamptz null,
        "legacy_redirect_revert" jsonb null,
        "renamed_at" timestamptz not null,
        "announcing_at" timestamptz null,
        "announced_at" timestamptz null,
        constraint "category_upgrade_slug_renames_pkey" primary key ("id"),
        constraint "category_upgrade_slug_renames_reason_check"
          check ("reason" in ('grammar', 'duplicate', 'grammar_and_duplicate'))
      );
    `);
    // The former-spelling disable's revert record (audit-state §4); `if not exists` for a table an
    // earlier run of this migration created without it (`down()` keeps the table).
    await this.execute(`alter table "category_upgrade_slug_renames" add column if not exists "legacy_redirect_revert" jsonb null;`);
    // The other category of a tie (coordinator ruling Q1, 2026-12-21; US3 scenario 4) — no foreign
    // key, as `category_id`: the record outlives a later delete of either. `if not exists` for the
    // same reason as the column above.
    await this.execute(`alter table "category_upgrade_slug_renames" add column if not exists "tie_category_id" uuid null;`);
    await this.execute(
      `create index if not exists "category_upgrade_slug_renames_category_idx" on "category_upgrade_slug_renames" ("category_id");`,
    );
    await this.execute(`
      create unique index if not exists "category_upgrade_slug_renames_legacy_unique"
        on "category_upgrade_slug_renames" ("old_slug") where "legacy_redirect";
    `);
    await this.execute(`
      create index if not exists "category_upgrade_slug_renames_unannounced_idx"
        on "category_upgrade_slug_renames" ("renamed_at", "id") where "announced_at" is null;
    `);

    // --- 3. The data step ---------------------------------------------------------
    // Held to the end of the migration's transaction (review of PR #2719, item 4): during a rolling
    // deploy an old instance's insert or slug write between this read and the index swap could
    // make `create unique index` fail, or leave a slug outside the grammar the record never names.
    // `share row exclusive` blocks every write to `categories` and lets reads through; the
    // `category_url_keys` foreign key above already takes it on a fresh install, not on a re-run.
    await this.execute(`lock table "categories" in share row exclusive mode;`);
    const rows = (await this.execute(`
      select "id", "parent_category_id", "slug", "sort_order",
             to_char("created_at" at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as "created_at",
             "is_active"
        from "categories" where "deleted_at" is null
    `)) as Array<{
      id: string;
      parent_category_id: string | null;
      slug: string;
      sort_order: number;
      /** To the microsecond, in UTC: a JS `Date` keeps milliseconds only, and the §5b SQL compares all of it. */
      created_at: string;
      is_active: boolean;
    }>;
    const plan = planCategorySlugUpgrade(
      rows.map((row) => ({
        id: row.id,
        parentId: row.parent_category_id,
        slug: row.slug,
        sortOrder: Number(row.sort_order),
        createdAt: row.created_at,
        isActive: row.is_active,
      })),
    );
    if (plan.length > 0) {
      // This run's timestamp, as the database spells it: the closing block echoes exactly the rows
      // stamped with it.
      const [stamp] = (await this.execute(`select clock_timestamp()::text as "at"`)) as Array<{ at: string }>;
      const renamedAt = stamp!.at;
      // A renamed member's new slug is no stored slug, so those go first; a keeper's normalised
      // spelling may be a stored slug one of them gives up.
      for (const change of [...plan].sort((a, b) => Number(a.keeper) - Number(b.keeper))) {
        await this.execute(`update "categories" set "slug" = ? where "id" = ?`, [change.newSlug, change.categoryId]);
        if (change.legacyRedirect) {
          // An earlier run's record may hold the same spelling (up → down → an import re-created it →
          // up): the storefront now serves this category there, so the newer record takes the 308.
          await this.execute(
            `update "category_upgrade_slug_renames" set "legacy_redirect" = false where "old_slug" = ? and "legacy_redirect"`,
            [change.oldSlug],
          );
        }
        await this.execute(
          `insert into "category_upgrade_slug_renames"
             ("category_id", "old_slug", "new_slug", "reason", "tie", "tie_category_id", "legacy_redirect", "renamed_at")
           values (?, ?, ?, ?, ?, ?, ?, ?::timestamptz)`,
          [change.categoryId, change.oldSlug, change.newSlug, change.reason, change.tie, change.tieCategoryId, change.legacyRedirect, renamedAt],
        );
      }
      await this.execute(`
        do $$
        declare r record;
        begin
          for r in
            select "category_id", "old_slug", "new_slug", "reason"
              from "category_upgrade_slug_renames"
             where "renamed_at" = '${renamedAt.replace(/'/g, "''")}'::timestamptz
             order by "old_slug", "category_id"
          loop
            raise notice 'catalog: category % slug changed from "%" to "%" (%)', r.category_id, r.old_slug, r.new_slug, r.reason;
          end loop;
        end
        $$;
      `);
    }

    // --- 4. Global-key uniqueness ---------------------------------------------------
    await this.execute(`drop index if exists "categories_parent_slug_unique";`);
    await this.execute(`
      create unique index if not exists "categories_slug_live_unique"
        on "categories" ("slug") where "deleted_at" is null;
    `);
  }

  override async down(): Promise<void> {
    // The renamed slugs and `category_upgrade_slug_renames` stay (see the class doc).
    await this.execute(`drop index if exists "categories_slug_live_unique";`);
    await this.execute(`
      create unique index if not exists "categories_parent_slug_unique"
        on "categories" (coalesce("parent_category_id", '00000000-0000-0000-0000-000000000000'::uuid), "slug")
        where "deleted_at" is null;
    `);
    await this.execute(`drop table if exists "category_url_keys";`);
  }
}
