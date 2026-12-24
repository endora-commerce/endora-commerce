import type { EntityManager } from '@mikro-orm/postgresql';
import { categoryUrlKeySchema } from '@endora-commerce/contracts';

/**
 * Issue #3087 — the slugs the 0.117.0 upgrade replaced, read for what stored a category by its
 * slug: Page Builder documents, and through them `filter[category]`.
 *
 * A row counts when the storefront served the category at the old slug (`legacy_redirect`), so a
 * former slug names one category. A row whose redirect an operator switched off since still counts
 * (`legacy_redirect_disabled_at`): that decides what the old address answers, not which category
 * an editor chose.
 */
const NAMES_ITS_CATEGORY = `(r."legacy_redirect" or r."legacy_redirect_disabled_at" is not null)`;

/** Former slugs by category id, over every category; a category without one has no entry. */
export async function formerCategorySlugs(em: EntityManager): Promise<Map<string, string[]>> {
  const rows = await em.execute<Array<{ category_id: string; old_slug: string }>>(
    `select r."category_id", r."old_slug" from "category_upgrade_slug_renames" r
      where ${NAMES_ITS_CATEGORY}
      order by r."old_slug"`,
  );
  const byCategory = new Map<string, string[]>();
  for (const row of rows) {
    const slugs = byCategory.get(row.category_id);
    if (slugs) slugs.push(row.old_slug);
    else byCategory.set(row.category_id, [row.old_slug]);
  }
  return byCategory;
}

/**
 * The slug a category has now, for a slug a document may have stored; the slug itself when the
 * upgrade recorded nothing for it. A former slug is outside the key grammar, so a slug inside it
 * costs no read.
 */
export async function currentCategorySlug(em: EntityManager, slug: string): Promise<string> {
  if (categoryUrlKeySchema.safeParse(slug).success) return slug;
  const [row] = await em.execute<Array<{ slug: string }>>(
    `select c."slug" from "category_upgrade_slug_renames" r
       join "categories" c on c."id" = r."category_id" and c."deleted_at" is null
      where r."old_slug" = ? and ${NAMES_ITS_CATEGORY}
      limit 1`,
    [slug],
  );
  return row?.slug ?? slug;
}
