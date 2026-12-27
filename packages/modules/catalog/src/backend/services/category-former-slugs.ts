import type { EntityManager } from '@mikro-orm/postgresql';
import { categoryUrlKeySchema } from '@endora-commerce/contracts';
import { uuidArrayLiteral } from './sql-id-arrays.js';

/**
 * The slugs a category had before, read for what stored it by its slug: Page Builder documents, and
 * through them `filter[category]`. Two records hold them:
 * - `category_former_slugs` (issue #3088) — every Global key an operator or an integration replaced.
 *   A key that a category takes loses its row; the reads check for a live holder all the same,
 *   because fixtures and seeds write categories past the service;
 * - `category_upgrade_slug_renames` (issue #3087) — the slugs the 0.117.0 upgrade replaced. A row
 *   counts when the storefront served the category at the old slug (`legacy_redirect`), so a former
 *   slug names one category. A row whose redirect an operator switched off since still counts
 *   (`legacy_redirect_disabled_at`): that decides what the old address answers, not which category
 *   an editor chose.
 */
const NAMES_ITS_CATEGORY = `(r."legacy_redirect" or r."legacy_redirect_disabled_at" is not null)`;

const HAS_NO_HOLDER = `not exists (select 1 from "categories" h where h."slug" = f."slug" and h."deleted_at" is null)`;

/** Former slugs by category id, over every category; a category without one has no entry. */
export async function formerCategorySlugs(em: EntityManager): Promise<Map<string, string[]>> {
  const rows = await em.execute<Array<{ category_id: string; slug: string }>>(
    `select r."category_id", r."old_slug" as "slug" from "category_upgrade_slug_renames" r
      where ${NAMES_ITS_CATEGORY}
     union
     select f."category_id", f."slug" from "category_former_slugs" f
      where ${HAS_NO_HOLDER}
      order by "slug"`,
  );
  const byCategory = new Map<string, string[]>();
  for (const row of rows) {
    const slugs = byCategory.get(row.category_id);
    if (slugs) slugs.push(row.slug);
    else byCategory.set(row.category_id, [row.slug]);
  }
  return byCategory;
}

/**
 * The slug a category has now, for a slug a document may have stored; the slug itself when a live
 * category has it, or nothing is recorded for it. The upgrade replaced slugs outside the key grammar
 * only, and no slug outside it was given since, so one record is read, by its key.
 */
export async function currentCategorySlug(em: EntityManager, slug: string): Promise<string> {
  const from = categoryUrlKeySchema.safeParse(slug).success
    ? `"category_former_slugs" f join "categories" c on c."id" = f."category_id" and c."deleted_at" is null
       where f."slug" = ? and ${HAS_NO_HOLDER}`
    : `"category_upgrade_slug_renames" r join "categories" c on c."id" = r."category_id" and c."deleted_at" is null
       where r."old_slug" = ? and ${NAMES_ITS_CATEGORY}`;
  const [row] = await em.execute<Array<{ slug: string }>>(`select c."slug" from ${from} limit 1`, [slug]);
  return row?.slug ?? slug;
}

/**
 * The three writes below are for `CategoryUrlKeyService` alone, in the transaction of its change and
 * under its key locks, so every way of changing a key keeps the record.
 */

/** A category's Global key went from `from` to `to`. */
export async function moveFormerCategorySlug(em: EntityManager, categoryId: string, from: string, to: string): Promise<void> {
  await claimFormerCategorySlugs(em, [to]);
  await em.execute(
    `insert into "category_former_slugs" ("slug", "category_id") values (?, ?)
     on conflict ("slug") do update set "category_id" = excluded."category_id", "replaced_at" = now()`,
    [from, categoryId],
  );
}

/** A category took these Global keys: they mean it now, and are nobody's former key. */
export async function claimFormerCategorySlugs(em: EntityManager, slugs: readonly string[]): Promise<void> {
  await em.execute(`delete from "category_former_slugs" where "slug" = any(?::text[])`, [uuidArrayLiteral(slugs)]);
}

/** A deleted category's former keys go with it. */
export async function dropFormerCategorySlugs(em: EntityManager, categoryId: string): Promise<void> {
  await em.execute(`delete from "category_former_slugs" where "category_id" = ?`, [categoryId]);
}
