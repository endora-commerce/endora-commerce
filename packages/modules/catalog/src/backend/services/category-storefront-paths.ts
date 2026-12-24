import type { EntityManager } from '@mikro-orm/postgresql';
import { categoryLogicalPath, sameLanguage, toScopeChannel } from '@endora-commerce/contracts';
import type { ListingCondition } from './product-availability.sql.js';
import { effectiveKeyAt, type KeyRowLike } from './url-key.service.js';

/**
 * Feature 214 (T015; `contracts/ports-and-events.md` §4) — the category address functions, the
 * seam shared with spec 213's category `UrlAddressSource`: the effective logical path per channel
 * language of every **reachable** category (live, active, every ancestor the same — the tree's
 * rule), and which (language, logical path) pairs are a live category address (resolve steps 1–2).
 * Every sales channel is considered; there is no membership filter (ruling OQ-2).
 */

export interface CategoryPathsChannel {
  id: string;
  languages: readonly string[];
  defaultLanguage: string;
}

/** The keys that are a live address of a category at (C, L): its effective key, its Channel key, its Global key. */
export function liveCategoryKeysAt(rows: readonly KeyRowLike[], slug: string, channelId: string, languageCode: string): Set<string> {
  const keys = new Set<string>([slug, effectiveKeyAt(rows, slug, channelId, languageCode)]);
  const channelKey = rows.find((row) => row.salesChannelId === channelId && row.languageCode === null);
  if (channelKey) keys.add(channelKey.key);
  return keys;
}

/** The key of a `/c/<encoded key>` logical path, or `null` for any other path. */
export function categoryKeyOfLogicalPath(path: string): string | null {
  const match = /^\/c\/([^/]+)$/.exec(path);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

interface ReachableRow {
  id: string;
  slug: string;
}

/**
 * The reachable categories: walked down from the active live roots through active live children,
 * so an inactive or deleted ancestor (or a missing parent) hides the subtree.
 */
const REACHABLE = `with recursive "reach" as (
    select c."id", c."slug" from "categories" c
     where c."parent_category_id" is null and c."deleted_at" is null and c."is_active"
    union all
    select c."id", c."slug" from "categories" c join "reach" r on c."parent_category_id" = r."id"
     where c."deleted_at" is null and c."is_active"
  )`;

async function keyRows(em: EntityManager, channelId: string, categoryIds: readonly string[]): Promise<Map<string, KeyRowLike[]>> {
  const out = new Map<string, KeyRowLike[]>();
  if (categoryIds.length === 0) return out;
  const rows = await em.execute<Array<{ category_id: string; language_code: string | null; key: string }>>(
    `select "category_id"::text as "category_id", "language_code", "key" from "category_url_keys"
      where "sales_channel_id" = ? and "category_id" = any(array[?]::uuid[])`,
    [channelId, [...categoryIds]],
  );
  for (const row of rows) {
    const list = out.get(row.category_id) ?? [];
    list.push({ salesChannelId: channelId, languageCode: row.language_code, key: row.key });
    out.set(row.category_id, list);
  }
  return out;
}

/**
 * The effective key at one (channel, language) of each category given — what the storefront reads
 * (`CategoryNode.urlKey`, a product's `categories[].urlKey`) carry. One statement: the channel's key
 * rows of those categories, or of the whole channel when `scope` is `'channel'` (the tree reads every
 * category, so a filter on the ids would only be longer). Applies no reachability: the caller has
 * already chosen what it shows.
 */
export async function effectiveCategoryKeysAt(
  em: EntityManager,
  categories: ReadonlyArray<{ id: string; slug: string }>,
  channelId: string,
  languageCode: string,
  scope: 'ids' | 'channel' = 'ids',
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (categories.length === 0) return out;
  const rows =
    scope === 'channel'
      ? await channelKeyRows(em, channelId)
      : await keyRows(em, channelId, [...new Set(categories.map((category) => category.id))]);
  for (const category of categories) out.set(category.id, effectiveKeyAt(rows.get(category.id) ?? [], category.slug, channelId, languageCode));
  return out;
}

async function channelKeyRows(em: EntityManager, channelId: string): Promise<Map<string, KeyRowLike[]>> {
  const out = new Map<string, KeyRowLike[]>();
  const rows = await em.execute<Array<{ category_id: string; language_code: string | null; key: string }>>(
    `select "category_id"::text as "category_id", "language_code", "key" from "category_url_keys" where "sales_channel_id" = ?`,
    [channelId],
  );
  for (const row of rows) {
    const list = out.get(row.category_id) ?? [];
    list.push({ salesChannelId: channelId, languageCode: row.language_code, key: row.key });
    out.set(row.category_id, list);
  }
  return out;
}

function pathsOf(rows: readonly KeyRowLike[], slug: string, channel: CategoryPathsChannel): Map<string, string> {
  const languages = toScopeChannel(channel).languages;
  return new Map(languages.map((languageCode) => [languageCode, categoryLogicalPath(effectiveKeyAt(rows, slug, channel.id, languageCode))]));
}

/** A reachable category, as {@link reachableCategories} answers it. */
export type ReachableCategory = Readonly<ReachableRow>;

/**
 * The **reachable** categories among the ids: the tree's rule, which no channel changes. One walk,
 * so a caller that reads several channels walks once and passes the answer to
 * {@link storefrontPathsOfReachable} per channel.
 */
export async function reachableCategories(
  em: EntityManager,
  categoryIds: readonly string[],
  /** `scope`: only the categories it admits. A caller that passes one is asking about one channel. */
  options: { readonly scope?: ListingCondition } = {},
): Promise<ReachableCategory[]> {
  const ids = [...new Set(categoryIds)];
  if (ids.length === 0) return [];
  const { scope } = options;
  return em.execute<ReachableRow[]>(
    `${REACHABLE} select r."id"::text as "id", r."slug" from "reach" r
      where r."id" = any(array[?]::uuid[])${scope === undefined ? '' : ` and ${scope.sql('r')}`}`,
    [ids, ...(scope?.params ?? [])],
  );
}

/** Effective logical path per channel language of each category given, already known reachable: one read of the channel's key rows. */
export async function storefrontPathsOfReachable(
  em: EntityManager,
  reachable: readonly ReachableCategory[],
  channel: CategoryPathsChannel,
): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  if (reachable.length === 0) return out;
  const rows = await keyRows(em, channel.id, reachable.map((row) => row.id));
  for (const category of reachable) out.set(category.id, pathsOf(rows.get(category.id) ?? [], category.slug, channel));
  return out;
}

/** Effective logical path per channel language of every **reachable** category among the ids. */
export async function categoryStorefrontPaths(
  em: EntityManager,
  categoryIds: readonly string[],
  channel: CategoryPathsChannel,
  /** `scope`: only the categories it admits (issue #2680's `categoriesShownInChannel`). */
  options: { readonly scope?: ListingCondition } = {},
): Promise<Map<string, Map<string, string>>> {
  return storefrontPathsOfReachable(em, await reachableCategories(em, categoryIds, options), channel);
}

/** How deep the upward walk of {@link listCategoryStorefrontPaths} goes before it calls a chain a cycle. */
const MAX_ANCESTRY = 1_000;

/**
 * The next live, active categories after `after` in id order (at most `scan`), each kept only when
 * its ancestors up to a root are all live and active — the {@link REACHABLE} rule, decided by
 * walking **up** from the candidates rather than down from every root. A missing, deleted or
 * inactive ancestor ends the walk short of a root; a parent cycle never reaches one.
 */
const reachableAfter = (scope: ListingCondition | undefined): string => `with recursive "candidate" as (
    select c."id", c."slug", c."parent_category_id" from "categories" c
     where c."deleted_at" is null and c."is_active" and (?::uuid is null or c."id" > ?::uuid) and (?::uuid is null or c."id" < ?::uuid)
      ${scope === undefined ? '' : `and ${scope.sql('c')}`}
     order by c."id" asc limit ?
  ), "up" ("start", "parent", "depth") as (
    select k."id", k."parent_category_id", 0 from "candidate" k
    union all
    select u."start", p."parent_category_id", u."depth" + 1 from "up" u
      join "categories" p on p."id" = u."parent" and p."deleted_at" is null and p."is_active"
     where u."depth" < ${MAX_ANCESTRY}
  )
  select k."id"::text as "id", k."slug",
         exists (select 1 from "up" u where u."start" = k."id" and u."parent" is null) as "reachable"
    from "candidate" k order by k."id" asc`;

/**
 * Every reachable category's effective paths on the channel, paged by category id (for
 * `listAddresses`). Each page scans the next candidates by id and checks their ancestry, so its cost
 * follows the page, not the tree (review of PR #2719: the page no longer recomputes the reachable
 * set of the whole tree). A page before the last is full.
 */
export async function listCategoryStorefrontPaths(
  em: EntityManager,
  channel: CategoryPathsChannel,
  cursor: string | null,
  limit: number,
  /** `before`: only ids below it. `scope`: only the candidates it admits; ancestors are not asked. */
  options: { readonly before?: string | null; readonly scope?: ListingCondition } = {},
): Promise<{ items: Array<{ categoryId: string; paths: Map<string, string> }>; next: string | null }> {
  const scan = Math.max(limit + 1, 200);
  const before = options.before ?? null;
  const statement = reachableAfter(options.scope);
  const page: ReachableRow[] = [];
  let after = cursor;
  for (;;) {
    const batch = await em.execute<Array<ReachableRow & { reachable: boolean }>>(statement, [
      after,
      after,
      before,
      before,
      ...(options.scope?.params ?? []),
      scan,
    ]);
    for (const row of batch) if (row.reachable && page.length <= limit) page.push({ id: row.id, slug: row.slug });
    if (page.length > limit || batch.length < scan) break;
    after = batch[batch.length - 1]!.id;
  }
  const items = page.slice(0, limit);
  const rows = await keyRows(em, channel.id, items.map((row) => row.id));
  return {
    items: items.map((category) => ({ categoryId: category.id, paths: pathsOf(rows.get(category.id) ?? [], category.slug, channel) })),
    next: page.length > limit ? items[items.length - 1]!.id : null,
  };
}

/**
 * Which (language, logical path) pairs are a **live** category address on the channel: the key is,
 * for a reachable category, its effective key at L or another of its current keys at L (its Channel
 * key, its Global key) — exactly resolve steps 1–2. A key that is only another language's effective
 * key (resolve step 3, a 307) is **not** live. Answers the indexes of the live items.
 */
export async function classifyCategoryPaths(
  em: EntityManager,
  channel: { id: string; languages: readonly string[] },
  items: readonly { languageCode: string; logicalPath: string }[],
  /** `scope`: only the categories it admits hold a key (issue #2680's `categoriesShownInChannel`). */
  options: { readonly scope?: ListingCondition } = {},
): Promise<Set<number>> {
  return new Set((await categoriesAtPaths(em, channel, items, options)).keys());
}

/**
 * The lookup behind {@link classifyCategoryPaths}, with the holder: item index → the reachable
 * category whose live address at (C, L) the item is. Feature 220's `entitiesAtPaths` of the
 * `categories` sitemap source answers from it. Two statements whatever the number of items, none
 * when no item is a category path. Categories keep no former key.
 */
export async function categoriesAtPaths(
  em: EntityManager,
  channel: { id: string; languages: readonly string[] },
  items: readonly { languageCode: string; logicalPath: string }[],
  /** `scope`: only the categories it admits hold a key (issue #2680's `categoriesShownInChannel`). */
  options: { readonly scope?: ListingCondition } = {},
): Promise<Map<number, string>> {
  const live = new Map<number, string>();
  const keys = [...new Set(items.map((item) => categoryKeyOfLogicalPath(item.logicalPath)).filter((key): key is string => key !== null))];
  if (keys.length === 0) return live;
  const scope = options.scope;
  // The reachable holders of any of the keys: by their Global key or by a key row on the channel.
  const holders = await em.execute<ReachableRow[]>(
    `${REACHABLE} select r."id"::text as "id", r."slug" from "reach" r
      where (r."slug" = any(array[?]::text[])
         or exists (select 1 from "category_url_keys" k
                     where k."category_id" = r."id" and k."sales_channel_id" = ? and k."key" = any(array[?]::text[])))${
           scope === undefined ? '' : `
        and ${scope.sql('r')}`
         }`,
    [keys, channel.id, keys, ...(scope?.params ?? [])],
  );
  const rows = await keyRows(em, channel.id, holders.map((row) => row.id));
  items.forEach((item, index) => {
    const key = categoryKeyOfLogicalPath(item.logicalPath);
    if (key === null || !channel.languages.some((code) => sameLanguage(code, item.languageCode))) return;
    for (const holder of holders) {
      if (liveCategoryKeysAt(rows.get(holder.id) ?? [], holder.slug, channel.id, item.languageCode).has(key)) {
        live.set(index, holder.id);
        return;
      }
    }
  });
  return live;
}
